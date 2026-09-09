"""统一岗位目录与增量采集服务（R1/R2/R3）。

SQLite 是唯一业务事实源；``job_scraper/seen_jobs.json`` 只是兼容视图。
设计对应任务书：

- 两阶段：``plan_sync`` 在详情请求前判定哪些岗位需要详情（R1），
  ``commit_sync`` 在抓取后事务式落库（列表含完整 JD 时直接使用，
  不发冗余详情请求）。
- 身份：``job_identity.resolve_source_job_id`` 生成
  ``provider|tenant|source_job_id`` 稳定键（R2）；不同稳定 ID 的
  同名岗位绝不合并；复合指纹只产生“疑似重复”候选。
- 状态：``source_state`` 区分 open / closed_by_source / unavailable /
  unknown（R3）。401/403/404/429/超时/验证码都是采集问题，不证明关闭；
  过期在读取时按可靠 ``deadline_date`` 推导，不写死成 closed。
- 计数：list/detail 请求数、缓存命中、新增/更新/未变化/疑似重复/失败、
  partial/truncated 全部进入 ``source_runs.details_json``。

网络操作发生在进程外（Bun CLI / 浏览器）；本模块只做本地 SQLite 读写，
事务保持短小。并发详情抓取用 ``detail_claims`` 租约（默认 10 分钟，
超时可被后续运行接管）去重。
"""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

from . import config
from .job_identity import (
    canonical_tenant,
    composite_fingerprint,
    identity_key,
    job_id_from_key,
    normalize_url,
    resolve_source_job_id,
)

DETAIL_LEASE_SECONDS = 600
DETAIL_RETRY_LIMIT = 3
PUBLIC_JOB_FIELDS = (
    "job_id", "company", "title", "location", "work_mode", "category",
    "salary_raw", "days_per_week", "months", "posted_date", "deadline_raw",
    "deadline_date", "first_seen_at", "last_detail_at", "jd_text",
)

# 发现来源 → 投递适配器名称。None 表示暂无自动提交能力（不混为一个字段）。
DISCOVERY_TO_PORTAL: dict[str, str | None] = {
    "tencent": "tencent",
    "shixiseng": "shixiseng",
    "hotjob": "hotjob",
    "bytedance": "bytedance",
    "xiaohongshu": "xiaohongshu",
    "bilibili": "bilibili",
    "boss": None,          # BOSS 只读辅助，不自动打招呼
    "zhaopin": "zhaopin",
    "nowcoder": None,      # 牛客常跳企业官网
    "company": None,       # 公司官网按 host 走 generic/greenhouse 等，逐岗位人工判定
    "linkedin": None,
    "freehire": None,
}

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def today() -> str:
    return time.strftime("%Y-%m-%d")


def clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = str(value).strip()
    return _CONTROL_CHARS.sub(" ", text)


def parse_deadline(raw: Any) -> str:
    """只接受可靠的 YYYY-MM-DD；其余保留原文、日期位留空（不猜截止时刻）。"""
    text = clean_text(raw)
    return text[:10] if _DATE_RE.match(text) else ""


# ---------------------------------------------------------------------------
# 连接与 schema
# ---------------------------------------------------------------------------

def connect(path: Path | str | None = None) -> sqlite3.Connection:
    # 与 application_store 共用同一个业务 SQLite（任务书 R2：在现有 SQLite 中扩展）。
    target = Path(path) if path else config.APPLICATION_DB
    target.parent.mkdir(parents=True, exist_ok=True)
    from .sqlite_connection import ClosingConnection
    conn = sqlite3.connect(target, timeout=30, factory=ClosingConnection)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 30000")
    init_db(conn)
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    statements = [
        """
        CREATE TABLE IF NOT EXISTS jobs (
          job_id TEXT PRIMARY KEY,
          company TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          work_mode TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT '',
          salary_raw TEXT NOT NULL DEFAULT '',
          days_per_week INTEGER,
          months INTEGER,
          degree TEXT NOT NULL DEFAULT '',
          jd_text TEXT NOT NULL DEFAULT '',
          jd_hash TEXT NOT NULL DEFAULT '',
          content_version INTEGER NOT NULL DEFAULT 0,
          posted_date TEXT NOT NULL DEFAULT '',
          deadline_raw TEXT NOT NULL DEFAULT '',
          deadline_date TEXT NOT NULL DEFAULT '',
          first_seen_at TEXT NOT NULL,
          last_detail_at TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_sources (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id TEXT NOT NULL REFERENCES jobs(job_id),
          provider TEXT NOT NULL,
          tenant TEXT NOT NULL DEFAULT '_',
          source_job_id TEXT NOT NULL,
          url TEXT NOT NULL DEFAULT '',
          url_normalized TEXT NOT NULL DEFAULT '',
          source_state TEXT NOT NULL DEFAULT 'open',
          last_seen_at TEXT NOT NULL DEFAULT '',
          last_detail_at TEXT NOT NULL DEFAULT '',
          last_fetch_status TEXT NOT NULL DEFAULT '',
          last_error TEXT NOT NULL DEFAULT '',
          failed_streak INTEGER NOT NULL DEFAULT 0,
          missing_streak INTEGER NOT NULL DEFAULT 0,
          closed_at TEXT NOT NULL DEFAULT '',
          closed_reason TEXT NOT NULL DEFAULT '',
          discovered_via TEXT NOT NULL DEFAULT '',
          UNIQUE(provider, tenant, source_job_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_decisions (
          job_id TEXT PRIMARY KEY REFERENCES jobs(job_id),
          favorite INTEGER NOT NULL DEFAULT 0,
          disliked INTEGER NOT NULL DEFAULT 0,
          queue_status TEXT NOT NULL DEFAULT '',
          queue_reason TEXT NOT NULL DEFAULT '',
          resume_path TEXT NOT NULL DEFAULT '',
          resume_filename TEXT NOT NULL DEFAULT '',
          fit_hint TEXT NOT NULL DEFAULT 'unknown',
          queue_added_at TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_rankings (
          job_id TEXT PRIMARY KEY REFERENCES jobs(job_id),
          rank_score REAL,
          rank_verdict TEXT NOT NULL DEFAULT '',
          location_verdict TEXT NOT NULL DEFAULT '',
          language_gate TEXT NOT NULL DEFAULT '',
          language_note TEXT NOT NULL DEFAULT '',
          strengths_json TEXT NOT NULL DEFAULT '[]',
          gaps_json TEXT NOT NULL DEFAULT '[]',
          deadline TEXT NOT NULL DEFAULT '',
          rank_status TEXT NOT NULL DEFAULT 'ranked',
          jd_version INTEGER,
          profile_version TEXT NOT NULL DEFAULT '',
          rule_version TEXT NOT NULL DEFAULT '',
          rank_date TEXT NOT NULL DEFAULT ''
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_dup_candidates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id_a TEXT NOT NULL REFERENCES jobs(job_id),
          job_id_b TEXT NOT NULL REFERENCES jobs(job_id),
          provider_a TEXT NOT NULL DEFAULT '',
          provider_b TEXT NOT NULL DEFAULT '',
          fingerprint TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          resolution TEXT NOT NULL DEFAULT '',
          resolved_at TEXT NOT NULL DEFAULT '',
          UNIQUE(job_id_a, job_id_b)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_fingerprints (
          fingerprint TEXT NOT NULL,
          job_id TEXT NOT NULL REFERENCES jobs(job_id),
          PRIMARY KEY(fingerprint, job_id)
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS detail_claims (
          job_id TEXT PRIMARY KEY,
          claim_token TEXT NOT NULL,
          claimed_at TEXT NOT NULL
        )
        """,
        """
        CREATE TABLE IF NOT EXISTS job_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id TEXT NOT NULL REFERENCES jobs(job_id),
          kind TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        )
        """,
        # source_runs 与 application_store.init_db 的定义一致（同一个业务库）；
        # 目录服务独立运行（测试/迁移）时也需要这张表。
        """
        CREATE TABLE IF NOT EXISTS source_runs (
          id TEXT PRIMARY KEY,
          portal TEXT NOT NULL,
          status TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT '',
          keyword TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          discovered_count INTEGER NOT NULL DEFAULT 0,
          new_count INTEGER NOT NULL DEFAULT 0,
          entry_url TEXT NOT NULL DEFAULT '',
          message TEXT NOT NULL DEFAULT '',
          started_at TEXT NOT NULL,
          finished_at TEXT NOT NULL,
          details_json TEXT NOT NULL DEFAULT '{}'
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_jobs_company_title ON jobs(company, title)",
        "CREATE INDEX IF NOT EXISTS idx_jobs_location ON jobs(location)",
        "CREATE INDEX IF NOT EXISTS idx_jobs_deadline ON jobs(deadline_date)",
        "CREATE INDEX IF NOT EXISTS idx_sources_provider ON job_sources(provider, tenant)",
        "CREATE INDEX IF NOT EXISTS idx_sources_url ON job_sources(url_normalized)",
        "CREATE INDEX IF NOT EXISTS idx_sources_state ON job_sources(source_state)",
        "CREATE INDEX IF NOT EXISTS idx_decisions_queue ON job_decisions(queue_status)",
        "CREATE INDEX IF NOT EXISTS idx_events_job ON job_events(job_id, created_at)",
    ]
    for statement in statements:
        conn.execute(statement)
    # applications/job_search.db 由 application_store 管理；这里只在表存在时补 job_id 列。
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "applications" in tables:
        _ensure_column(conn, "applications", "job_id", "job_id TEXT NOT NULL DEFAULT ''")
    conn.commit()


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> None:
    cols = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")
        conn.commit()


# ---------------------------------------------------------------------------
# 身份解析与两阶段计划（R1/R2）
# ---------------------------------------------------------------------------

def prepare_item(item: dict[str, Any]) -> dict[str, Any]:
    """规范化一条来源记录：确定 provider/tenant/source_job_id/job_id。"""
    provider = (item.get("provider") or "").strip().lower()
    url = clean_text(item.get("url"))
    tenant = canonical_tenant(item.get("tenant"))
    source_job_id = resolve_source_job_id(provider, item.get("source_job_id"), url)
    url_norm = normalize_url(url, provider) or url
    key = identity_key(provider, tenant, source_job_id)
    out = dict(item)
    out.update({
        "provider": provider,
        "tenant": tenant,
        "source_job_id": source_job_id,
        "url": url,
        "url_normalized": url_norm,
        "identity_key": key,
        "job_id": job_id_from_key(key),
    })
    return out


def _jd_hash(text: str) -> str:
    return hashlib.sha256("\n".join(text.split()).encode("utf-8")).hexdigest()[:32]


def plan_sync(items: list[dict[str, Any]], *, db_path: Path | None = None,
              refresh_details: bool = False, claim_token: str | None = None,
              claim: bool = True) -> dict[str, Any]:
    """两阶段第一步：为每条列表记录决定是否需要详情请求（R1）。

    返回 decisions：原 item 字段 + job_id + action。
    action: fetch_detail（历史无可用详情或列表给出变化信号）、
            use_list（列表本身含完整 JD）、skip_unchanged、skip_detail_failed_recently。
    claim=True 时持有租约（detail_claims），防止并发运行为同一岗位重复抓详情；
    预览模式传 claim=False，只读判定不落任何租约行。
    """
    token = claim_token or (uuid.uuid4().hex if claim else "preview")
    decisions: list[dict[str, Any]] = []
    with connect(db_path) as conn:
        stale_cutoff = time.time() - DETAIL_LEASE_SECONDS
        conn.execute("DELETE FROM detail_claims WHERE claimed_at < ?", (
            time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(stale_cutoff)),
        ))
        for raw in items:
            item = prepare_item(raw)
            job_id = item["job_id"]
            action = "skip_unchanged"
            reason = ""
            row = conn.execute(
                "SELECT js.job_id AS known, js.last_detail_at, js.last_fetch_status, js.source_state, "
                "js.failed_streak, j.jd_hash AS jd_hash, j.content_version FROM job_sources js "
                "JOIN jobs j ON j.job_id = js.job_id "
                "WHERE js.provider = ? AND js.tenant = ? AND js.source_job_id = ?",
                (item["provider"], item["tenant"], item["source_job_id"]),
            ).fetchone()
            list_jd = clean_text(item.get("jd_text"))
            list_signal = clean_text(item.get("list_updated_at"))
            if row is None:
                if list_jd:
                    action, reason = "use_list", "新岗位，列表已含完整 JD"
                else:
                    action, reason = "fetch_detail", "新岗位，尚无详情"
            else:
                if item["job_id"] != row["known"]:  # pragma: no cover - defensive
                    reason = "身份冲突"
                has_detail = bool(row["last_detail_at"]) and bool(row["jd_hash"])
                if refresh_details:
                    action, reason = "fetch_detail", "显式 --refresh-details"
                elif not has_detail:
                    if row["last_fetch_status"] == "failed" and int(row["failed_streak"] or 0) >= DETAIL_RETRY_LIMIT:
                        action, reason = "skip_detail_failed_recently", (
                            f"详情连续失败 {row['failed_streak']} 次已达重试上限；可用 --refresh-details 恢复"
                        )
                    elif list_jd:
                        action, reason = "use_list", "历史无详情，列表已含 JD"
                    else:
                        action, reason = "fetch_detail", "历史无可用详情（或此前失败），允许重取"
                elif list_jd and _jd_hash(list_jd) != row["jd_hash"]:
                    action, reason = "fetch_detail", "列表 JD 摘要与缓存不一致（变化信号）"
                elif list_signal and row["last_detail_at"] and list_signal > row["last_detail_at"][:10]:
                    action, reason = "fetch_detail", "列表更新时间晚于已存详情"
                else:
                    action, reason = "skip_unchanged", "已有详情且列表无变化信号"
            if action == "fetch_detail" and claim:
                claimed = conn.execute(
                    "INSERT OR IGNORE INTO detail_claims(job_id, claim_token, claimed_at) VALUES(?,?,?)",
                    (job_id, token, now()),
                )
                if claimed.rowcount == 0:
                    existing = conn.execute(
                        "SELECT claim_token FROM detail_claims WHERE job_id = ?", (job_id,)
                    ).fetchone()
                    if existing and existing["claim_token"] == token:
                        pass  # 同一运行重复出现在列表：沿用本运行的租约
                    else:
                        action, reason = "skip_detail_in_flight", "另一运行正在抓取该详情（租约内）"
            item["action"] = action
            item["plan_reason"] = reason
            decisions.append(item)
    return {"decisions": decisions, "claim_token": token}


# ---------------------------------------------------------------------------
# 提交落库（R1/R2/R3）
# ---------------------------------------------------------------------------

_JOB_FIELDS = (
    "company", "title", "location", "work_mode", "category", "salary_raw",
    "degree",
)
_INT_FIELDS = ("days_per_week", "months")


def _merge_job_fields(conn: sqlite3.Connection, job_id: str, item: dict[str, Any],
                      detail_ok: bool) -> tuple[bool, bool]:
    """更新岗位主档；空值不覆盖旧值（缺失 ≠ 删除）。返回 (有变化, 内容需升版本)。"""
    row = conn.execute(
        "SELECT company, title, location, work_mode, category, salary_raw, days_per_week, "
        "months, degree, jd_text, jd_hash, posted_date, deadline_raw, deadline_date "
        "FROM jobs WHERE job_id = ?", (job_id,),
    ).fetchone()
    changed = False
    content_changed = False
    updates: dict[str, Any] = {}

    # 非空新值才写入；空值永远不抹掉已有事实。title/location 变化算内容更新。
    for field in _JOB_FIELDS:
        value = clean_text(item.get(field))
        if value and (row is None or value != (row[field] or "")):
            updates[field] = value
            changed = True
            if field in {"title", "location", "company"}:
                content_changed = True
    for field in _INT_FIELDS:
        value = item.get(field)
        if isinstance(value, int) and value > 0 and (row is None or value != row[field]):
            updates[field] = value
            changed = True
            content_changed = True

    # JD 写入门控：详情成功永远可信；列表自带完整 JD 仅在岗位尚无详情时可用
    # （新岗位或历史缺详情）。已有完整详情时，变化必须来自 detail_ok，
    # 短列表摘要不得覆盖更完整的详情缓存。
    jd = clean_text(item.get("jd_text"))
    if jd:
        new_hash = _jd_hash(jd)
        existing_hash = (row["jd_hash"] or "") if row is not None else ""
        can_write = detail_ok or row is None or not existing_hash
        if can_write and new_hash != existing_hash:
            updates["jd_text"] = jd
            updates["jd_hash"] = new_hash
            changed = True
            content_changed = True

    for field in ("posted_date", "deadline_raw"):
        value = clean_text(item.get(field))
        if field == "deadline_raw" and not value:
            value = clean_text(item.get("deadline"))  # 原文兜底：无法解析的截止文本也保留
        if value and (row is None or not (row[field] or "")):
            updates[field] = value
            changed = True
    deadline_date = parse_deadline(item.get("deadline_date") or item.get("deadline"))
    if deadline_date and (row is None or deadline_date != (row["deadline_date"] or "")):
        updates["deadline_date"] = deadline_date
        changed = True
        content_changed = True

    if updates:
        assignments = ",".join(f"{field} = ?" for field in updates)
        conn.execute(
            f"UPDATE jobs SET {assignments}, updated_at = ? WHERE job_id = ?",
            (*updates.values(), now(), job_id),
        )
    return changed, content_changed


def _record_event(conn: sqlite3.Connection, job_id: str, kind: str, detail: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO job_events(job_id, kind, detail_json, created_at) VALUES(?,?,?,?)",
        (job_id, kind, json.dumps(detail, ensure_ascii=False), now()),
    )


def _upsert_source_state(source_row: sqlite3.Row | None, item: dict[str, Any],
                         detail_status: str | None) -> dict[str, Any]:
    """计算来源行的新状态（R3：不把访问失败当关闭）。"""
    old_status = source_row["last_fetch_status"] if source_row else ""
    old_streak = int(source_row["failed_streak"] or 0) if source_row else 0
    updates: dict[str, Any] = {
        "last_seen_at": now(),
        "last_fetch_status": detail_status or old_status,
        "last_error": clean_text(item.get("detail_error")) if detail_status == "failed" else "",
        "failed_streak": (old_streak + 1) if detail_status == "failed" else (0 if detail_status == "ok" else old_streak),
    }
    if detail_status == "ok":
        updates["last_detail_at"] = now()
    state = source_row["source_state"] if source_row else "open"
    if state in {"closed_by_source", "expired"}:
        # 重新出现：恢复同一 job_id（审计记录由调用方写入）。
        updates["source_state"] = "open"
        updates["closed_at"] = ""
        updates["closed_reason"] = ""
        updates["reopened"] = True
    return updates


def commit_sync(run: dict[str, Any], items: list[dict[str, Any]], *,
                db_path: Path | None = None, claim_token: str | None = None) -> dict[str, Any]:
    """两阶段第二步：把列表与详情结果事务式写入目录，返回运行计数。

    run: {"portal", "status", "mode", "keyword", "location", "entry_url",
          "started_at", "truncated", "partial", "list_requests", "detail_requests"}
    item: prepare_item 的输出（可选 jd_text/deadline/detail_status/detail_error）。
    """
    stamp = now()
    stats = {
        "list_requests": max(0, int(run.get("list_requests") or 0)),
        "detail_requests": 0,
        "detail_cache_hits": 0,
        "added": 0,
        "updated": 0,
        "unchanged": 0,
        "suspected_duplicates": 0,
        "failures": 0,
        "truncated": bool(run.get("truncated")),
        "partial": bool(run.get("partial")),
    }
    seen_in_run: dict[str, dict[str, Any]] = {}
    prepared_items: list[dict[str, Any]] = []
    with connect(db_path) as conn:
        for raw in items:
            item = prepare_item(raw)
            prepared_items.append(item)
            job_id = item["job_id"]
            detail_status = item.get("detail_status")
            detail_ok = detail_status == "ok"
            action = item.get("action")
            if detail_status in {"ok", "failed"}:
                stats["detail_requests"] += 1
            elif detail_status is None and action in {"skip_unchanged", "skip_detail_in_flight"}:
                stats["detail_cache_hits"] += 1
            if detail_status == "failed":
                stats["failures"] += 1

            existing = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            is_new = existing is None
            if is_new:
                conn.execute(
                    "INSERT INTO jobs(job_id, first_seen_at, created_at, updated_at) VALUES(?,?,?,?)",
                    (job_id, stamp, stamp, stamp),
                )
                stats["added"] += 1
            changed, content_changed = _merge_job_fields(conn, job_id, item, detail_ok)
            if not is_new and changed:
                stats["updated"] += 1
            elif not is_new:
                stats["unchanged"] += 1
            if content_changed:
                conn.execute(
                    "UPDATE jobs SET content_version = content_version + 1, updated_at = ? WHERE job_id = ?",
                    (stamp, job_id),
                )
                _record_event(conn, job_id, "content_changed", {"fields_changed": True})

            source_row = conn.execute(
                "SELECT * FROM job_sources WHERE provider = ? AND tenant = ? AND source_job_id = ?",
                (item["provider"], item["tenant"], item["source_job_id"]),
            ).fetchone()
            source_updates = _upsert_source_state(source_row, item, detail_status)
            reopened = source_updates.pop("reopened", False)
            if source_row is None:
                columns = {
                    "job_id": job_id,
                    "provider": item["provider"],
                    "tenant": item["tenant"],
                    "source_job_id": item["source_job_id"],
                    "url": item.get("url") or "",
                    "url_normalized": item.get("url_normalized") or "",
                    "source_state": "open",
                    "discovered_via": clean_text(run.get("portal")),
                    "missing_streak": 0,
                    **{k: v for k, v in source_updates.items() if k in {
                        "last_seen_at", "last_detail_at", "last_fetch_status", "last_error"}},
                }
                conn.execute(
                    f"INSERT INTO job_sources({','.join(columns)}) VALUES({','.join('?' for _ in columns)})",
                    tuple(columns.values()),
                )
            else:
                assignments = ",".join(f"{field} = ?" for field in source_updates)
                conn.execute(
                    f"UPDATE job_sources SET {assignments} WHERE id = ?",
                    (*source_updates.values(), source_row["id"]),
                )
                if reopened:
                    _record_event(conn, job_id, "source_reopened", {"provider": item["provider"]})

            # 疑似重复候选：不同身份 + 相同复合指纹（低置信度，仅提示）。
            fp = composite_fingerprint(item.get("company") or "", item.get("title") or "",
                                       item.get("location") or "")
            if fp and clean_text(item.get("company")) and clean_text(item.get("title")):
                conn.execute(
                    "INSERT OR IGNORE INTO job_fingerprints(fingerprint, job_id) VALUES(?,?)",
                    (fp, job_id),
                )
                others = conn.execute(
                    "SELECT DISTINCT js.job_id, js.provider FROM job_fingerprints jf "
                    "JOIN job_sources js ON js.job_id = jf.job_id "
                    "WHERE jf.fingerprint = ? AND jf.job_id != ?",
                    (fp, job_id),
                ).fetchall()
                for other in others:
                    a, b = sorted([job_id, other["job_id"]])
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO job_dup_candidates"
                        "(job_id_a, job_id_b, provider_a, provider_b, fingerprint) VALUES(?,?,?,?,?)",
                        (a, b, item["provider"], other["provider"], fp),
                    )
                    if cur.rowcount:
                        stats["suspected_duplicates"] += 1

            if detail_status == "ok":
                conn.execute("DELETE FROM detail_claims WHERE job_id = ?", (job_id,))
            seen_in_run[job_id] = item

        # 运行历史：只存计数与必要观察，不重复保存完整 JD。
        run_id = str(run.get("id") or uuid.uuid4().hex)
        details = {
            "batch_id": run.get("batch_id") or run_id,
            "list_requests": stats["list_requests"],
            "detail_requests": stats["detail_requests"],
            "detail_cache_hits": stats["detail_cache_hits"],
            "added": stats["added"],
            "updated": stats["updated"],
            "unchanged": stats["unchanged"],
            "suspected_duplicates": stats["suspected_duplicates"],
            "failures": stats["failures"],
            "truncated": stats["truncated"],
            "partial": stats["partial"],
            "errors": run.get("errors") or [],
            "items": [
                {
                    "job_id": it["job_id"],
                    "title": clean_text(it.get("title")),
                    "company": clean_text(it.get("company")),
                    "location": clean_text(it.get("location")),
                    "date": it.get("date"),
                    "url": it.get("url"),
                    "action": it.get("action"),
                }
                for it in prepared_items
            ],
        }
        conn.execute(
            "INSERT OR IGNORE INTO source_runs(id, portal, status, mode, keyword, location, "
            "discovered_count, new_count, entry_url, message, started_at, finished_at, details_json) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                run_id,
                clean_text(run.get("portal")) or "other",
                clean_text(run.get("status")) or ("partial" if stats["partial"] else "success"),
                clean_text(run.get("mode")),
                clean_text(run.get("keyword")),
                clean_text(run.get("location")),
                len(items),
                stats["added"],
                clean_text(run.get("entry_url")),
                clean_text(run.get("message")),
                clean_text(run.get("started_at")) or stamp,
                stamp,
                json.dumps(details, ensure_ascii=False),
            ),
        )
        if claim_token:
            # 本运行处理过的岗位全部释放租约（失败的也已记录 failed_streak，
            # 下次运行按重试上限判定，不再被租约阻塞）。
            conn.execute("DELETE FROM detail_claims WHERE claim_token = ?", (claim_token,))
        conn.commit()
    return {"stats": stats, "run_id": run_id}


# ---------------------------------------------------------------------------
# 读取（公开字段白名单 / 私人叠加 / facets）
# ---------------------------------------------------------------------------

def _effective_state(job_row: sqlite3.Row, source_states: list[str]) -> str:
    """展示状态：可靠截止日期已过 → expired；其余看来源状态聚合。"""
    deadline = job_row["deadline_date"] or ""
    if deadline and deadline < today():
        return "expired"
    if any(s == "closed_by_source" for s in source_states):
        return "closed"
    return "open"


def get_job(job_id: str, *, db_path: Path | None = None, include_private: bool = False) -> dict[str, Any] | None:
    with connect(db_path) as conn:
        row = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        if row is None:
            return None
        sources = [
            dict(s) for s in conn.execute(
                "SELECT provider, tenant, url, url_normalized, source_state, last_seen_at, "
                "last_detail_at, last_fetch_status, last_error FROM job_sources WHERE job_id = ?",
                (job_id,),
            )
        ]
        out = {field: row[field] for field in PUBLIC_JOB_FIELDS}
        out["state"] = _effective_state(row, [s["source_state"] for s in sources])
        out["sources"] = [
            {
                "provider": s["provider"],
                "url": s["url"] or s["url_normalized"],
                "source_state": s["source_state"],
                "last_seen_at": s["last_seen_at"],
                "last_detail_at": s["last_detail_at"],
                "last_fetch_status": s["last_fetch_status"],
                "last_error": s["last_error"] if include_private else "",
            }
            for s in sources
        ]
        if include_private:
            decision = conn.execute("SELECT * FROM job_decisions WHERE job_id = ?", (job_id,)).fetchone()
            ranking = conn.execute("SELECT * FROM job_rankings WHERE job_id = ?", (job_id,)).fetchone()
            out["decision"] = dict(decision) if decision else None
            out["ranking"] = _decode_ranking(ranking) if ranking else None
            portal = _submission_portals(sources)
            out["submission_portals"] = portal
        return out


def _decode_ranking(row: sqlite3.Row) -> dict[str, Any]:
    out = dict(row)
    for src, fallback in (("strengths_json", "strengths"), ("gaps_json", "gaps")):
        try:
            out[fallback] = json.loads(out.pop(src) or "[]")
        except Exception:
            out[fallback] = []
    return out


def _submission_portals(sources: list[dict[str, Any]]) -> list[str]:
    portals: list[str] = []
    for s in sources:
        mapped = DISCOVERY_TO_PORTAL.get(s["provider"])
        if mapped and mapped not in portals:
            portals.append(mapped)
    return portals


def list_jobs(*, db_path: Path | None = None, query: str = "", location: str = "",
              category: str = "", provider: str = "", work_mode: str = "",
              state: str = "", source_state: str = "", sort: str = "recent",
              page: int = 1, per_page: int = 30, include_private: bool = False,
              favorite: int | None = None, queue_status: str = "") -> dict[str, Any]:
    """分页岗位查询。公开模式不传 include_private，响应不含任何私人字段。"""
    per_page = max(1, min(per_page, 100))
    page = max(1, page)
    where: list[str] = []
    params: list[Any] = []
    if query:
        where.append("(jobs.title LIKE ? OR jobs.company LIKE ? OR jobs.jd_text LIKE ?)")
        like = f"%{query}%"
        params += [like, like, like]
    if location:
        where.append("jobs.location LIKE ?")
        params.append(f"%{location}%")
    if category:
        where.append("jobs.category LIKE ?")
        params.append(f"%{category}%")
    if work_mode:
        where.append("jobs.work_mode LIKE ?")
        params.append(f"%{work_mode}%")
    if provider:
        where.append("EXISTS (SELECT 1 FROM job_sources js WHERE js.job_id = jobs.job_id AND js.provider = ?)")
        params.append(provider)
    if source_state:
        where.append("EXISTS (SELECT 1 FROM job_sources js2 WHERE js2.job_id = jobs.job_id AND js2.source_state = ?)")
        params.append(source_state)
    if include_private and favorite is not None:
        where.append("EXISTS (SELECT 1 FROM job_decisions jd WHERE jd.job_id = jobs.job_id AND jd.favorite = ?)")
        params.append(1 if favorite else 0)
    if include_private and queue_status:
        where.append("EXISTS (SELECT 1 FROM job_decisions jd2 WHERE jd2.job_id = jobs.job_id AND jd2.queue_status = ?)")
        params.append(queue_status)

    where_sql = (" WHERE " + " AND ".join(where)) if where else ""
    # 排序同值兜底：稳定 job_id；空日期不伪造，直接排在有值之后。
    if sort == "deadline":
        order = ("ORDER BY (jobs.deadline_date = '') ASC, jobs.deadline_date ASC, jobs.job_id ASC")
    elif sort == "salary":
        order = "ORDER BY jobs.salary_raw DESC, jobs.job_id ASC"
    else:  # recent：优先最后见到的新鲜度，其次首次发现
        order = "ORDER BY jobs.first_seen_at DESC, jobs.job_id ASC"

    with connect(db_path) as conn:
        total_row = conn.execute(f"SELECT COUNT(*) FROM jobs{where_sql}", params).fetchone()
        total = int(total_row[0])
        rows = conn.execute(
            f"SELECT * FROM jobs{where_sql} {order} LIMIT ? OFFSET ?",
            (*params, per_page, (page - 1) * per_page),
        ).fetchall()
        items: list[dict[str, Any]] = []
        for row in rows:
            sources = [
                dict(s) for s in conn.execute(
                    "SELECT provider, url, url_normalized, source_state, last_seen_at, last_detail_at "
                    "FROM job_sources WHERE job_id = ?", (row["job_id"],),
                )
            ]
            item = {field: row[field] for field in PUBLIC_JOB_FIELDS if field != "jd_text"}
            item["state"] = _effective_state(row, [s["source_state"] for s in sources])
            item["sources"] = [
                {"provider": s["provider"], "url": s["url"] or s["url_normalized"],
                 "source_state": s["source_state"], "last_seen_at": s["last_seen_at"]}
                for s in sources
            ]
            if include_private:
                decision = conn.execute(
                    "SELECT favorite, disliked, queue_status, queue_reason, resume_path, resume_filename, fit_hint "
                    "FROM job_decisions WHERE job_id = ?", (row["job_id"],),
                ).fetchone()
                item["decision"] = dict(decision) if decision else None
                ranking = conn.execute(
                    "SELECT rank_score, rank_verdict, rank_status, location_verdict, language_gate "
                    "FROM job_rankings WHERE job_id = ?", (row["job_id"],),
                ).fetchone()
                item["ranking"] = dict(ranking) if ranking else None
            items.append(item)
        facets = _facets(conn)
    return {
        "total": total,
        "page": page,
        "per_page": per_page,
        "items": items,
        "facets": facets,
    }


def _facets(conn: sqlite3.Connection) -> dict[str, list[dict[str, Any]]]:
    facets: dict[str, list[dict[str, Any]]] = {}
    for field, table in (("location", "jobs"), ("category", "jobs"), ("work_mode", "jobs")):
        rows = conn.execute(
            f"SELECT {field} AS value, COUNT(*) AS count FROM {table} "
            "WHERE COALESCE({field}, '') != '' GROUP BY {field} ORDER BY count DESC LIMIT 30".format(field=field)
        ).fetchall()
        facets[field] = [{"value": r["value"], "count": r["count"]} for r in rows]
    providers = conn.execute(
        "SELECT provider AS value, COUNT(DISTINCT job_id) AS count FROM job_sources "
        "GROUP BY provider ORDER BY count DESC"
    ).fetchall()
    facets["provider"] = [{"value": r["value"], "count": r["count"]} for r in providers]
    return facets


# ---------------------------------------------------------------------------
# 私人决策 / 队列 / 排名导入（R4/R7）
# ---------------------------------------------------------------------------

def ensure_decision(conn: sqlite3.Connection, job_id: str) -> None:
    conn.execute(
        "INSERT OR IGNORE INTO job_decisions(job_id, created_at, updated_at) VALUES(?,?,?)",
        (job_id, now(), now()),
    )


def update_decision(job_id: str, changes: dict[str, Any], *, db_path: Path | None = None) -> dict[str, Any] | None:
    allowed = {"favorite", "disliked", "queue_status", "queue_reason", "resume_path",
               "resume_filename", "fit_hint"}
    clean = {k: v for k, v in changes.items() if k in allowed}
    if not clean:
        return None
    with connect(db_path) as conn:
        if conn.execute("SELECT 1 FROM jobs WHERE job_id = ?", (job_id,)).fetchone() is None:
            return None
        ensure_decision(conn, job_id)
        if "queue_status" in clean and clean["queue_status"] and clean["queue_status"] != "queued":
            clean.setdefault("queue_added_at", "")
        assignments = ",".join(f"{field} = ?" for field in clean)
        conn.execute(
            f"UPDATE job_decisions SET {assignments}, updated_at = ? WHERE job_id = ?",
            (*clean.values(), now(), job_id),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM job_decisions WHERE job_id = ?", (job_id,)).fetchone()
        return dict(row) if row else None


def queue_add(job_id: str, *, resume_path: str = "", resume_filename: str = "",
              db_path: Path | None = None) -> dict[str, Any] | None:
    """加入私人准备队列：缺评估/材料时进入对应待办状态并给出原因（R7）。"""
    with connect(db_path) as conn:
        job = conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        if job is None:
            return None
        ensure_decision(conn, job_id)
        decision = conn.execute("SELECT * FROM job_decisions WHERE job_id = ?", (job_id,)).fetchone()
        ranking = conn.execute("SELECT * FROM job_rankings WHERE job_id = ?", (job_id,)).fetchone()
        reasons: list[str] = []
        status = "ready"
        if ranking is None and (decision["fit_hint"] or "unknown") == "unknown":
            status = "waiting_eval"
            reasons.append("尚未完成匹配评估（/rank 或岗位定向评估）")
        if not resume_path:
            status = "waiting_materials" if status != "waiting_eval" else "waiting_eval"
            reasons.append("尚未绑定岗位定向简历")
        conn.execute(
            "UPDATE job_decisions SET queue_status = ?, queue_reason = ?, resume_path = ?, "
            "resume_filename = ?, queue_added_at = ?, updated_at = ? WHERE job_id = ?",
            (
                status, "; ".join(reasons), resume_path or decision["resume_path"],
                resume_filename or decision["resume_filename"],
                decision["queue_added_at"] or now(), now(), job_id,
            ),
        )
        _record_event(conn, job_id, "queue_added", {"status": status, "reasons": reasons})
        conn.commit()
        return dict(conn.execute("SELECT * FROM job_decisions WHERE job_id = ?", (job_id,)).fetchone())


def resolve_duplicate(candidate_id: int, resolution: str, *, keep: str = "",
                      db_path: Path | None = None) -> dict[str, Any] | None:
    """疑似重复处理：confirmed_duplicate（重定向引用并保留审计）或 kept_separate。"""
    if resolution not in {"confirmed_duplicate", "kept_separate"}:
        return None
    with connect(db_path) as conn:
        cand = conn.execute("SELECT * FROM job_dup_candidates WHERE id = ?", (candidate_id,)).fetchone()
        if cand is None:
            return None
        primary, secondary = cand["job_id_a"], cand["job_id_b"]
        if keep and keep in {cand["job_id_a"], cand["job_id_b"]}:
            primary, secondary = keep, (cand["job_id_b"] if keep == cand["job_id_a"] else cand["job_id_a"])
        conn.execute(
            "UPDATE job_dup_candidates SET status = 'resolved', resolution = ?, resolved_at = ? WHERE id = ?",
            (resolution, now(), candidate_id),
        )
        if resolution == "confirmed_duplicate":
            _record_event(conn, primary, "duplicate_merged", {
                "secondary_job_id": secondary,
                "candidate_id": candidate_id,
                "candidate_status": cand["status"],
            })
            # 重定向私人引用：决策与排名并入主记录（保留审计事件）。
            for table in ("job_decisions", "job_rankings"):
                row = conn.execute(f"SELECT * FROM {table} WHERE job_id = ?", (secondary,)).fetchone()
                if row is None:
                    continue
                if table == "job_decisions":
                    conn.execute("DELETE FROM job_decisions WHERE job_id = ?", (secondary,))
                    conn.execute(
                        "INSERT OR IGNORE INTO job_decisions(job_id, favorite, disliked, queue_status, "
                        "queue_reason, resume_path, resume_filename, fit_hint, queue_added_at, created_at, updated_at) "
                        "SELECT ?, favorite, disliked, queue_status, queue_reason, resume_path, resume_filename, "
                        "fit_hint, queue_added_at, created_at, updated_at FROM job_decisions WHERE job_id = ?",
                        (primary, secondary),
                    )
                else:
                    conn.execute("DELETE FROM job_rankings WHERE job_id = ?", (secondary,))
                    conn.execute(
                        "INSERT OR IGNORE INTO job_rankings(job_id, rank_score, rank_verdict, location_verdict, "
                        "language_gate, language_note, strengths_json, gaps_json, deadline, rank_status, "
                        "jd_version, profile_version, rule_version, rank_date) "
                        "SELECT ?, rank_score, rank_verdict, location_verdict, language_gate, language_note, "
                        "strengths_json, gaps_json, deadline, rank_status, jd_version, profile_version, "
                        "rule_version, rank_date FROM job_rankings WHERE job_id = ?",
                        (primary, secondary),
                    )
            conn.execute(
                "UPDATE job_sources SET job_id = ? WHERE job_id = ?", (primary, secondary),
            )
            conn.execute("UPDATE applications SET job_id = ? WHERE job_id = ?", (primary, secondary))
            conn.execute("DELETE FROM job_fingerprints WHERE job_id = ?", (secondary,))
            conn.execute("DELETE FROM jobs WHERE job_id = ?", (secondary,))
        else:
            _record_event(conn, primary, "duplicate_kept_separate", {
                "other_job_id": secondary, "candidate_id": candidate_id,
            })
        conn.commit()
        return dict(conn.execute("SELECT * FROM job_dup_candidates WHERE id = ?", (candidate_id,)).fetchone())


def list_duplicates(*, db_path: Path | None = None, status: str = "open") -> list[dict[str, Any]]:
    with connect(db_path) as conn:
        rows = conn.execute(
            "SELECT dc.id, dc.status, dc.resolution, dc.fingerprint, "
            "ja.company AS company_a, ja.title AS title_a, jb.company AS company_b, jb.title AS title_b, "
            "dc.provider_a, dc.provider_b "
            "FROM job_dup_candidates dc JOIN jobs ja ON ja.job_id = dc.job_id_a "
            "JOIN jobs jb ON jb.job_id = dc.job_id_b "
            "WHERE dc.status = ? ORDER BY dc.id DESC LIMIT 200",
            (status,),
        ).fetchall()
        return [dict(r) for r in rows]


# ---------------------------------------------------------------------------
# 兼容视图 seen_jobs.json（R4：单一权威写入在目录，视图可再生）
# ---------------------------------------------------------------------------

def export_seen_view(path: Path | None = None, *, db_path: Path | None = None) -> int:
    """从目录再生 seen_jobs.json 兼容视图（/rank、run_batch 继续可读）。"""
    target = path or config.SEEN_JOBS_JSON
    with connect(db_path) as conn:
        rows = conn.execute(
            "SELECT j.job_id, j.company, j.title, j.location, j.deadline_date, j.deadline_raw, "
            "j.first_seen_at, jd.fit_hint, jd.queue_status, jd.favorite, "
            "jr.rank_score, jr.rank_verdict, jr.rank_status, jr.location_verdict, jr.language_gate, "
            "jr.language_note, jr.deadline AS ranking_deadline, jr.strengths_json, jr.gaps_json, "
            "js.provider, js.source_job_id, js.url, js.url_normalized, js.source_state "
            "FROM jobs j "
            "LEFT JOIN job_decisions jd ON jd.job_id = j.job_id "
            "LEFT JOIN job_rankings jr ON jr.job_id = j.job_id "
            "JOIN job_sources js ON js.job_id = j.job_id "
            "ORDER BY j.first_seen_at DESC, j.job_id"
        ).fetchall()
    seen: dict[str, dict[str, Any]] = {}
    for row in rows:
        # 与旧 seen 语义一致：每个 (portal, 站点岗位 ID) 一个条目；同一岗位
        # 多来源时取第一个来源，避免同岗位重复占位。
        key = f"{row['provider']}:{row['source_job_id']}"
        if key in seen:
            continue
        entry: dict[str, Any] = {
            "title": row["title"],
            "company": row["company"],
            "url": row["url"] or row["url_normalized"],
            "first_seen": (row["first_seen_at"] or "")[:10],
            "deadline": row["ranking_deadline"] or row["deadline_date"] or row["deadline_raw"] or None,
            "location": row["location"] or "",
            "fit": _seen_fit(row),
            "status": _seen_status(row),
            "portal": f"{row['provider']}-search" if row["provider"] != "company" else "company-careers-search",
            "source": "catalog",
            "job_id": row["job_id"],
        }
        if row["rank_score"] is not None:
            entry.update({
                "rank_score": row["rank_score"],
                "rank_verdict": row["rank_verdict"],
                "rank_date": "",  # rank_date 由 ingest 保留
                "location_verdict": row["location_verdict"] or "",
                "language_gate": row["language_gate"] or "",
            })
            if row["language_note"]:
                entry["language_note"] = row["language_note"]
            try:
                strengths = json.loads(row["strengths_json"] or "[]")
                gaps = json.loads(row["gaps_json"] or "[]")
            except Exception:
                strengths, gaps = [], []
            if strengths:
                entry["strengths"] = strengths
            if gaps:
                entry["gaps"] = gaps
        seen[key] = entry
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({"seen": seen}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(target)
    return len(seen)


def _seen_fit(row: sqlite3.Row) -> str:
    if row["favorite"]:
        return "high"
    hint = row["fit_hint"] or "unknown"
    return hint


def _seen_status(row: sqlite3.Row) -> str:
    if row["rank_status"] == "expired":
        return "expired"
    if row["queue_status"] in {"submitted", "submission_unknown", "reviewing"}:
        return "queued"
    if row["rank_status"] == "ranked":
        return "ranked"
    return "new"


def ingest_seen_view(path: Path | None = None, *, db_path: Path | None = None) -> dict[str, int]:
    """把外部对 seen_jobs.json 的编辑（/rank 的评分与状态）吸收回目录。

    /rank 仍按原流程写 seen_jobs.json；本函数在每次同步前调用，
    保证目录是唯一权威、视图编辑不会被下一次导出覆盖。
    """
    source = path or config.SEEN_JOBS_JSON
    counts = {"entries": 0, "ranked": 0, "expired": 0, "missing_in_catalog": 0}
    if not source.exists():
        return counts
    try:
        payload = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return counts
    entries = payload.get("seen", {}) if isinstance(payload, dict) else {}
    with connect(db_path) as conn:
        for key, entry in entries.items():
            if not isinstance(entry, dict):
                continue
            counts["entries"] += 1
            job_id = str(entry.get("job_id") or "")
            if not job_id or conn.execute("SELECT 1 FROM jobs WHERE job_id = ?", (job_id,)).fetchone() is None:
                # 旧条目：按 URL/身份尽力回链；链不上就跳过（不凭空造目录）。
                url = clean_text(entry.get("url"))
                row = None
                if url:
                    row = conn.execute(
                        "SELECT job_id FROM job_sources WHERE url_normalized = ? OR url = ? LIMIT 1",
                        (normalize_url(url), url),
                    ).fetchone()
                if row is None:
                    counts["missing_in_catalog"] += 1
                    continue
                job_id = row["job_id"]
            rank_status = "ranked" if entry.get("status") == "ranked" else (
                "expired" if entry.get("status") == "expired" else ""
            )
            if rank_status == "expired":
                counts["expired"] += 1
            elif rank_status == "ranked":
                counts["ranked"] += 1
            if entry.get("rank_score") is not None or rank_status:
                deadline = clean_text(entry.get("deadline"))
                conn.execute(
                    "INSERT INTO job_rankings(job_id, rank_score, rank_verdict, location_verdict, "
                    "language_gate, language_note, strengths_json, gaps_json, deadline, rank_status, rank_date) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(job_id) DO UPDATE SET rank_score = COALESCE(excluded.rank_score, rank_score), "
                    "rank_verdict = COALESCE(NULLIF(excluded.rank_verdict, ''), rank_verdict), "
                    "location_verdict = COALESCE(NULLIF(excluded.location_verdict, ''), location_verdict), "
                    "language_gate = COALESCE(NULLIF(excluded.language_gate, ''), language_gate), "
                    "language_note = COALESCE(NULLIF(excluded.language_note, ''), language_note), "
                    "strengths_json = CASE WHEN excluded.strengths_json != '[]' THEN excluded.strengths_json ELSE strengths_json END, "
                    "gaps_json = CASE WHEN excluded.gaps_json != '[]' THEN excluded.gaps_json ELSE gaps_json END, "
                    "deadline = COALESCE(NULLIF(excluded.deadline, ''), deadline), "
                    "rank_status = CASE WHEN excluded.rank_status != '' THEN excluded.rank_status ELSE rank_status END, "
                    "rank_date = COALESCE(NULLIF(excluded.rank_date, ''), rank_date)",
                    (
                        job_id, entry.get("rank_score"), clean_text(entry.get("rank_verdict")),
                        clean_text(entry.get("location_verdict")), clean_text(entry.get("language_gate")),
                        clean_text(entry.get("language_note")),
                        json.dumps(entry.get("strengths") or [], ensure_ascii=False),
                        json.dumps(entry.get("gaps") or [], ensure_ascii=False),
                        deadline, rank_status, clean_text(entry.get("rank_date")),
                    ),
                )
        conn.commit()
    return counts
