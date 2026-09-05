"""旧数据迁移（R4）：seen_jobs.json / apply_log.json / tracker → 统一岗位目录。

原则：
- 迁移前先做本地、gitignored、带版本的备份；SQLite 处于 WAL 时用
  ``sqlite3.Connection.backup`` 取一致性快照，不只复制主文件。
- 预览模式（默认）在临时目录运行完整导入，不写业务数据库、seen、tracker、
  来源运行历史，也不落迁移标记。
- 应用模式可重复执行（身份与 application ID 都是确定性的）。
- 产出 ``state/migration/report-<ts>.json``：旧 seen key / apply_log key →
  新 job_id 的映射，以及无法判定项。
- 损坏数据显式报告，不吞异常后当成空库。
"""
from __future__ import annotations

import argparse
import csv
import json
import shutil
import sqlite3
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from . import application_store, config, job_catalog
from .job_catalog import clean_text, prepare_item
from .job_identity import normalize_url

MIGRATION_VERSION = 1
CSV_FIELDS = {
    "date": "", "company": "", "sector": "", "role": "", "role_type": "",
    "channel": "", "status": "", "contact_person": "", "fit_rating": "",
    "notes": "", "cv_file": "", "cover_letter_file": "", "source": "", "deadline": "",
}


# ---------------------------------------------------------------------------
# 备份与恢复
# ---------------------------------------------------------------------------

def _backup_paths() -> tuple[Path, str]:
    stamp = time.strftime("%Y%m%d_%H%M%S")
    root = config.STATE_DIR / "backups" / f"migration-{stamp}"
    return root, stamp


def create_backup(*, include_tracker: bool = True) -> Path:
    """一致性备份业务 SQLite 与 JSON/CSV 源文件（全部位于 gitignored state/）。"""
    root, stamp = _backup_paths()
    root.mkdir(parents=True, exist_ok=True)
    if config.APPLICATION_DB.exists():
        source = sqlite3.connect(config.APPLICATION_DB)
        destination = sqlite3.connect(root / "job_search.db")
        with destination:
            source.backup(destination)
        destination.close()
        source.close()
    for name, path in (
        ("seen_jobs.json", config.SEEN_JOBS_JSON),
        ("apply_log.json", config.APPLY_LOG),
        ("job_search_tracker.csv", config.TRACKER_CSV) if include_tracker else (None, None),
    ):
        if name and path and Path(path).exists():
            shutil.copy2(path, root / name)
    (root / "manifest.json").write_text(json.dumps({
        "kind": "offer-harvester-migration-backup",
        "version": MIGRATION_VERSION,
        "created_at": job_catalog.now(),
        "files": sorted(p.name for p in root.iterdir() if p.name != "manifest.json"),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"备份完成: {root}")
    return root


def restore_backup(backup_dir: Path) -> int:
    manifest = backup_dir / "manifest.json"
    if not manifest.exists():
        print(f"不是有效的备份目录（缺少 manifest.json）: {backup_dir}")
        return 2
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    if payload.get("kind") != "offer-harvester-migration-backup":
        print("manifest 类型不匹配，拒绝恢复")
        return 2
    if (backup_dir / "job_search.db").exists():
        source = sqlite3.connect(backup_dir / "job_search.db")
        target = sqlite3.connect(config.APPLICATION_DB)
        with target:
            source.backup(target)
        target.close()
        source.close()
    mapping = {
        "seen_jobs.json": config.SEEN_JOBS_JSON,
        "apply_log.json": config.APPLY_LOG,
        "job_search_tracker.csv": config.TRACKER_CSV,
    }
    for name, target_path in mapping.items():
        source_file = backup_dir / name
        if source_file.exists():
            target_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_file, target_path)
    print(f"已从 {backup_dir} 恢复（版本 {payload.get('version')}）")
    return 0


# ---------------------------------------------------------------------------
# 源数据读取（显式报告损坏，不吞异常）
# ---------------------------------------------------------------------------

def _read_seen(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"seen_jobs.json 无法解析（{error}）；已停止，不会当作空库处理") from error
    seen = payload.get("seen") if isinstance(payload, dict) else None
    if not isinstance(seen, dict):
        raise ValueError("seen_jobs.json 缺少有效 seen 对象；已停止")
    return seen


def _read_apply_log(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise ValueError(f"apply_log.json 无法解析（{error}）；已停止") from error
    apps = payload.get("applications") if isinstance(payload, dict) else None
    if not isinstance(apps, dict):
        raise ValueError("apply_log.json 缺少 applications 对象；已停止")
    return apps


def _read_tracker(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    if not path.exists():
        return [], []
    problems: list[str] = []
    rows: list[dict[str, str]] = []
    with open(path, encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        fields = reader.fieldnames or []
        for index, raw in enumerate(reader, start=2):
            if raw.get("company") is None and raw.get("role") is None:
                problems.append(f"tracker 第 {index} 行缺少字段分隔，已跳过")
                continue
            rows.append({k: (v or "") for k, v in raw.items() if k})
    return fields, problems + []


def _provider_from_portal(portal: str) -> str:
    name = clean_text(portal).removesuffix("-search")
    return "company" if name == "company-careers" else name


# ---------------------------------------------------------------------------
# 导入（预览与应用共用；目标由 db_path / seen_export 控制）
# ---------------------------------------------------------------------------

def migrate(*, mode: str = "preview", backup: bool = True) -> dict[str, Any]:
    started = job_catalog.now()
    report: dict[str, Any] = {
        "kind": "offer-harvester-migration",
        "version": MIGRATION_VERSION,
        "mode": mode,
        "started_at": started,
        "seen_entries": 0,
        "seen_imported": 0,
        "rankings_imported": 0,
        "apply_log_entries": 0,
        "tracker_rows": 0,
        "applications_linked": 0,
        "unresolved": [],
        "problems": [],
        "mapping": {},
        "backup": "",
    }

    if mode == "apply":
        if backup:
            report["backup"] = str(create_backup())
        db_path: Path | None = None          # 业务库
        work_seen = config.SEEN_JOBS_JSON    # 兼容视图最终会被导出刷新
        work_apply_log = config.APPLY_LOG
        work_tracker = config.TRACKER_CSV
    else:
        tmp = Path(tempfile.mkdtemp(prefix="oh-migrate-preview-"))
        db_path = tmp / "preview.db"
        work_seen = tmp / "seen_jobs.json"
        work_apply_log = tmp / "apply_log.json"
        work_tracker = tmp / "tracker.csv"
        # 预览同样基于一致性快照，不触碰任何业务文件。
        if config.APPLICATION_DB.exists():
            source = sqlite3.connect(config.APPLICATION_DB)
            dest = sqlite3.connect(db_path)
            with dest:
                source.backup(dest)
            dest.close()
            source.close()
        for src, dst in ((config.SEEN_JOBS_JSON, work_seen), (config.APPLY_LOG, work_apply_log),
                         (config.TRACKER_CSV, work_tracker)):
            if Path(src).exists():
                shutil.copy2(src, dst)
        report["preview_tmp"] = str(tmp)

    # 1. seen → 目录
    try:
        seen = _read_seen(work_seen)
    except ValueError as error:
        report["problems"].append(str(error))
        return report
    report["seen_entries"] = len(seen)
    mapping: dict[str, str] = {}
    for key, entry in seen.items():
        if not isinstance(entry, dict) or not clean_text(entry.get("url")):
            report["unresolved"].append({"seen_key": key, "reason": "缺少 url，无法建立身份"})
            continue
        # 视图再生后的条目自带 job_id：已迁移过的直接短路（幂等）。
        existing_job_id = clean_text(entry.get("job_id"))
        if existing_job_id:
            with job_catalog.connect(db_path) as conn:
                known = conn.execute("SELECT 1 FROM jobs WHERE job_id = ?", (existing_job_id,)).fetchone()
            if known:
                mapping[key] = existing_job_id
                report["already_migrated"] = report.get("already_migrated", 0) + 1
                continue
        portal = clean_text(entry.get("portal")) or key.split(":", 1)[0]
        provider = _provider_from_portal(portal)
        key_provider = key.split(":", 1)[0] if ":" in key else provider
        source_job_id = key.split(":", 1)[1] if ":" in key else ""
        item = prepare_item({
            "provider": provider,
            "tenant": "",
            "source_job_id": source_job_id,
            "url": clean_text(entry.get("url")),
            "title": clean_text(entry.get("title")),
            "company": clean_text(entry.get("company")),
            "location": clean_text(entry.get("location")),
            "deadline": clean_text(entry.get("deadline")),
        })
        job_id = item["job_id"]
        mapping[key] = job_id
        job_catalog.commit_sync(
            {
                "portal": provider,
                "status": "success",
                "mode": "migration",
                "keyword": "migrate",
                "message": f"迁移自 seen_jobs.json[{key}]",
                "started_at": started,
            },
            [dict(item, detail_status=None)],
            db_path=db_path,
        )
        report["seen_imported"] += 1
        extra = {
            k: v for k, v in entry.items()
            if k not in {"title", "company", "url", "first_seen", "deadline", "location",
                         "fit", "status", "portal", "source"}
        }
        if extra:
            with job_catalog.connect(db_path) as conn:
                job_catalog._record_event(conn, job_id, "legacy_entry", {"seen_key": key, "fields": extra})
                conn.commit()
        # 评分/否决等私人字段 → rankings/decisions
        fit = clean_text(entry.get("fit"))
        status = clean_text(entry.get("status"))
        has_rank = entry.get("rank_score") is not None or status in {"ranked", "expired"}
        if has_rank:
            with job_catalog.connect(db_path) as conn:
                conn.execute(
                    "INSERT INTO job_rankings(job_id, rank_score, rank_verdict, location_verdict, "
                    "language_gate, language_note, strengths_json, gaps_json, deadline, rank_status, rank_date) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(job_id) DO UPDATE SET rank_score=COALESCE(excluded.rank_score, rank_score), "
                    "rank_verdict=COALESCE(NULLIF(excluded.rank_verdict,''), rank_verdict), "
                    "location_verdict=COALESCE(NULLIF(excluded.location_verdict,''), location_verdict), "
                    "language_gate=COALESCE(NULLIF(excluded.language_gate,''), language_gate), "
                    "rank_status=CASE WHEN excluded.rank_status != '' THEN excluded.rank_status ELSE rank_status END, "
                    "rank_date=COALESCE(NULLIF(excluded.rank_date,''), rank_date)",
                    (
                        job_id, entry.get("rank_score"), clean_text(entry.get("rank_verdict")),
                        clean_text(entry.get("location_verdict")), clean_text(entry.get("language_gate")),
                        clean_text(entry.get("language_note")),
                        json.dumps(entry.get("strengths") or [], ensure_ascii=False),
                        json.dumps(entry.get("gaps") or [], ensure_ascii=False),
                        clean_text(entry.get("deadline")),
                        "expired" if status == "expired" else ("ranked" if status == "ranked" else ""),
                        clean_text(entry.get("rank_date")),
                    ),
                )
                conn.commit()
            report["rankings_imported"] += 1
        if fit and fit != "unknown":
            job_catalog.update_decision(job_id, {"fit_hint": fit}, db_path=db_path)

    # 2. apply_log / tracker → applications（保留原 application ID 与时间线）并回链 job_id
    try:
        apply_log = _read_apply_log(work_apply_log)
    except ValueError as error:
        report["problems"].append(str(error))
        apply_log = {}
    report["apply_log_entries"] = len(apply_log)
    for key, entry in apply_log.items():
        if not isinstance(entry, dict):
            report["problems"].append(f"apply_log[{key}] 不是对象，已跳过")
            continue
        app = application_store.record_application(
            clean_text(entry.get("portal")), clean_text(entry.get("company")),
            clean_text(entry.get("title")), clean_text(entry.get("url")),
            clean_text(entry.get("status")) or "discovered",
            resume=entry.get("resume"), receipt=entry.get("receipt"),
            error=entry.get("error"), steps=entry.get("steps") or [],
            created_at=entry.get("ts"), db_path=db_path,
        )
        _link_application(app["id"], clean_text(entry.get("url")),
                          clean_text(entry.get("company")), clean_text(entry.get("title")),
                          mapping, report, db_path)

    fields, problems = _read_tracker(work_tracker)
    if fields and set(CSV_FIELDS) - {f.strip().lower() for f in fields}:
        missing = sorted(set(CSV_FIELDS) - {f.strip().lower() for f in fields})
        report["problems"].append(f"tracker 缺少标准列 {missing}；仍按现有列导入")
    report["problems"].extend(problems)
    tracker_rows = 0
    if fields:
        with open(work_tracker, encoding="utf-8-sig", newline="") as handle:
            reader = csv.DictReader(handle)
            for index, row in enumerate(reader, start=2):
                if not clean_text(row.get("company")) or not clean_text(row.get("role")):
                    report["problems"].append(f"tracker 第 {index} 行缺 company/role，已跳过")
                    continue
                tracker_rows += 1
                app = application_store.record_application(
                    clean_text(row.get("channel")), clean_text(row.get("company")),
                    clean_text(row.get("role")), clean_text(row.get("source")),
                    clean_text(row.get("status")) or "discovered",
                    resume=row.get("cv_file"), created_at=(row.get("date") or "") + (
                        " 00:00:00" if len(row.get("date") or "") == 10 else ""),
                    sector=clean_text(row.get("sector")), role_type=clean_text(row.get("role_type")),
                    fit_rating=clean_text(row.get("fit_rating")), deadline=clean_text(row.get("deadline")),
                    contact_person=clean_text(row.get("contact_person")), notes=clean_text(row.get("notes")),
                    cover_letter=clean_text(row.get("cover_letter_file")), db_path=db_path,
                )
                _link_application(app["id"], clean_text(row.get("source")),
                                  clean_text(row.get("company")), clean_text(row.get("role")),
                                  mapping, report, db_path)
    report["tracker_rows"] = tracker_rows

    report["mapping"] = mapping
    report["finished_at"] = job_catalog.now()
    if mode == "apply":
        out_dir = config.STATE_DIR / "migration"
        out_dir.mkdir(parents=True, exist_ok=True)
        out = out_dir / f"report-{time.strftime('%Y%m%d_%H%M%S')}.json"
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        report["report_path"] = str(out)
        try:
            job_catalog.export_seen_view()
        except Exception as error:  # 视图再生失败不回滚目录
            report["problems"].append(f"seen 兼容视图再生失败: {error}")
    else:
        out_dir = Path(report.get("preview_tmp", "."))

    return report


def _link_application(app_id: str, url: str, company: str, title: str,
                      mapping: dict[str, str], report: dict[str, Any],
                      db_path: Path | None) -> None:
    """把 application 关联到目录 job_id：URL 规范化匹配优先，其次 seen 映射键。"""
    job_id = ""
    if url:
        with job_catalog.connect(db_path) as conn:
            row = conn.execute(
                "SELECT job_id FROM job_sources WHERE url_normalized = ? OR url = ? LIMIT 1",
                (normalize_url(url), url),
            ).fetchone()
        if row:
            job_id = row["job_id"]
    if not job_id:
        for seen_key, candidate in mapping.items():
            entry_company, _, entry_title = seen_key.partition(":")
            if entry_title and entry_company.lower() == company.lower() and entry_title.lower() == title.lower():
                job_id = candidate
                break
    if job_id:
        with job_catalog.connect(db_path) as conn:
            conn.execute("UPDATE applications SET job_id = ? WHERE id = ?", (job_id, app_id))
            conn.commit()
        report["applications_linked"] += 1
    else:
        report["unresolved"].append({"application_id": app_id, "reason": "未找到可回链的目录岗位"})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="旧数据迁移到统一岗位目录（R4）")
    sub = parser.add_subparsers(dest="command", required=True)
    p_migrate = sub.add_parser("migrate", help="迁移 seen/apply_log/tracker 到岗位目录")
    p_migrate.add_argument("--mode", choices=["preview", "apply"], default="preview",
                           help="默认 preview：临时库完整演练，不写业务数据")
    p_migrate.add_argument("--no-backup", action="store_true", help="apply 模式下跳过备份（不推荐）")
    p_migrate.set_defaults(func=lambda a: _run_migrate(a))
    p_restore = sub.add_parser("restore", help="从备份恢复业务数据")
    p_restore.add_argument("--backup", required=True)
    p_restore.set_defaults(func=lambda a: restore_backup(Path(a.backup)))

    args = parser.parse_args(argv)
    return args.func(args) or 0


def _run_migrate(args: argparse.Namespace) -> int:
    config.ensure_dirs()
    report = migrate(mode=args.mode, backup=not args.no_backup)
    printable = {k: v for k, v in report.items() if k != "mapping"}
    printable["mapping_size"] = len(report.get("mapping") or {})
    print(json.dumps(printable, ensure_ascii=False, indent=2))
    if report.get("problems"):
        print("存在问题（显式列出，不当作空库）：")
        for problem in report["problems"]:
            print(f"  ! {problem}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
