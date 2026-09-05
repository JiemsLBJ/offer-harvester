"""统一岗位目录测试（R1/R2/R3/R4 核心验收，无网络、无浏览器）。

用法：
  pytest automation/apply_bot/tests/test_job_catalog.py
  python automation/apply_bot/tests/test_job_catalog.py

覆盖任务书验收 A：
- 相同测试 batch 连续两次运行：第二次新增 0、旧岗位详情请求 0（调用计数证明）；
- 同一来源 ID 的 URL/标题/JD 变化保留 job_id；不同 ID 同名岗位独立；
  跟踪参数不造新记录；Moka fragment/tenant 不丢；
- 列表自带 JD、历史缺详情、详情失败恢复、显式刷新；
- 访问类失败不推导关闭；关闭+重现恢复同一 job_id；不自动重投；
- 并发 plan 不重复抓详情；失败详情不缓存为成功；
- 队列/决策不被再次同步重置。
- 迁移：预览不写、应用幂等、备份恢复、引号逗号 CSV、旧 JSON 扩展字段。
"""
from __future__ import annotations

import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
AUTOMATION_DIR = TESTS_DIR.parents[1]
sys.path.insert(0, str(AUTOMATION_DIR))

from apply_bot import application_store, config, job_catalog, migrate_legacy  # noqa: E402

TMP = TESTS_DIR / ".tmp" / "job_catalog"


def _fresh_db(name: str) -> Path:
    d = TMP / name
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True, exist_ok=True)
    return d / "catalog.db"


def _batch(**overrides):
    """一组稳定测试岗位（带调用计数探针的来源层由测试自行包装）。"""
    items = [
        {"provider": "tencent", "tenant": "_", "source_job_id": "1001",
         "url": "https://careers.tencent.com/jobdesc.html?postId=1001",
         "title": "数据分析实习生", "company": "腾讯", "location": "上海",
         "date": "2026-09-01"},
        {"provider": "shixiseng", "tenant": "_", "source_job_id": "inn_abc",
         "url": "https://www.shixiseng.com/intern/inn_abc",
         "title": "量化研究实习生", "company": "某基金", "location": "上海"},
    ]
    for item in items:
        item.update(overrides)
    return items


class CountingSource:
    """模拟来源层：统计列表/详情调用次数，验证两阶段边界。"""

    def __init__(self, details: dict[str, str] | None = None, fail_ids: set[str] | None = None):
        self.list_calls = 0
        self.detail_calls: list[str] = []
        self.details = details or {}
        self.fail_ids = fail_ids or set()

    def run_cycle(self, list_items: list[dict], db: Path, *, refresh: bool = False,
                  claim: bool = True) -> dict:
        self.list_calls += 1
        plan = job_catalog.plan_sync(list_items, db_path=db, refresh_details=refresh, claim=claim)
        committed: list[dict] = []
        for decision in plan["decisions"]:
            if decision["action"] == "fetch_detail" and claim:
                sid = decision["source_job_id"]
                self.detail_calls.append(sid)
                if sid in self.fail_ids:
                    decision.update(detail_status="failed", detail_error="HTTP 403")
                elif sid in self.details:
                    decision.update(jd_text=self.details[sid], detail_status="ok")
                else:
                    decision.update(detail_status="failed", detail_error="no detail channel")
            committed.append(decision)
        result = job_catalog.commit_sync(
            {"portal": "tencent", "status": "success", "list_requests": self.list_calls},
            committed, db_path=db, claim_token=plan.get("claim_token"),
        )
        return result


def test_two_runs_no_duplicate_details_or_adds():
    db = _fresh_db("two_runs")
    source = CountingSource(details={"1001": "岗位职责：数据分析", "inn_abc": "量化JD"})
    first = source.run_cycle(_batch(), db)
    assert first["stats"]["added"] == 2
    assert source.detail_calls.count("1001") == 1
    second = source.run_cycle(_batch(), db)
    assert second["stats"]["added"] == 0, "第二次运行不得新增"
    assert second["stats"]["detail_requests"] == 0, "旧岗位详情不得重取"
    assert second["stats"]["detail_cache_hits"] == 2
    assert source.detail_calls.count("1001") == 1, "详情请求计数必须证明只抓一次"
    assert source.detail_calls.count("inn_abc") == 1
    assert source.list_calls == 2, "列表每轮同步都可重新请求"


def test_identity_stability_and_isolation():
    from apply_bot.job_identity import normalize_url

    db = _fresh_db("identity")
    source = CountingSource(details={"1001": "JD-V1"})
    source.run_cycle(_batch(), db)
    conn = sqlite3.connect(db)
    original = conn.execute("SELECT job_id FROM job_sources WHERE source_job_id='1001'").fetchone()[0]
    conn.close()

    # 标题变化保留 job_id
    source.run_cycle(_batch(title="商业分析实习生"), db)
    # JD 变化保留 job_id（变化信号）
    source.run_cycle(_batch(title="商业分析实习生", jd_text="JD-V2"), db)
    # 跟踪参数不造新记录
    source.run_cycle([{"provider": "tencent", "source_job_id": "1001",
                       "url": "https://careers.tencent.com/jobdesc.html?postId=1001&utm_source=x&from=wechat",
                       "title": "商业分析实习生", "company": "腾讯", "location": "上海"}], db)
    conn = sqlite3.connect(db)
    rows = conn.execute("SELECT job_id FROM job_sources WHERE source_job_id='1001'").fetchall()
    assert len(rows) == 1 and rows[0][0] == original
    assert normalize_url("https://careers.tencent.com/jobdesc.html?postId=1001&utm_source=x",
                         "tencent").endswith("postId=1001")
    # Moka fragment 与 tenant 不丢
    moka = normalize_url("https://app.mokahr.com/campus/x/4#/job/12345?utm_source=see", "company")
    assert moka.endswith("#/job/12345"), moka
    # 未登记 provider 保守保留
    unk = normalize_url("https://example.com/jobs/1?source=wechat#top", "somewhere")
    assert "source=wechat" in unk and "#top" in unk
    # 不同稳定 ID 的同名岗位保持独立，并产生疑似重复候选
    source.run_cycle([{"provider": "tencent", "source_job_id": "2002",
                       "url": "https://careers.tencent.com/jobdesc.html?postId=2002",
                       "title": "商业分析实习生", "company": "腾讯", "location": "上海"}], db)
    conn = sqlite3.connect(db)
    titles = conn.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
    assert titles >= 3
    conn.close()
    dups = job_catalog.list_duplicates(db_path=db)
    assert any({d["company_a"], d["company_b"]} == {"腾讯"} for d in dups)
    # 疑似重复处理入口：保留独立记录
    if dups:
        job_catalog.resolve_duplicate(dups[0]["id"], "kept_separate", db_path=db)
        assert job_catalog.list_duplicates(db_path=db, status="open") == []


def test_list_jd_and_detail_recovery_paths():
    db = _fresh_db("detail_paths")
    # 1) 列表自带完整 JD：不发详情请求
    items = _batch(provider="company", source_job_id="j-1",
                   url="https://app.mokahr.com/campus/job/j-1", jd_text="完整JD" * 50)
    plan = job_catalog.plan_sync(items, db_path=db, claim=False)
    assert plan["decisions"][0]["action"] == "use_list"
    result = job_catalog.commit_sync({"portal": "company", "status": "success"},
                                     [dict(plan["decisions"][0], detail_status=None)], db_path=db)
    assert result["stats"]["detail_requests"] == 0
    job = job_catalog.get_job(plan["decisions"][0]["job_id"], db_path=db)
    assert job["jd_text"].startswith("完整JD")
    # 列表短摘要不得覆盖完整 JD
    job_catalog.commit_sync({"portal": "company", "status": "success"},
                            [dict(plan["decisions"][0], jd_text="短摘要", detail_status=None)], db_path=db)
    assert job_catalog.get_job(plan["decisions"][0]["job_id"], db_path=db)["jd_text"].startswith("完整JD")

    # 2) 历史缺详情 → 允许抓取；失败不标完成；恢复后成功
    source = CountingSource(details={"inn_abc": "量化JD"}, fail_ids={"inn_abc"})
    batch = _batch(provider="shixiseng", source_job_id="inn_abc",
                   url="https://www.shixiseng.com/intern/inn_abc")
    for _ in range(3):
        source.run_cycle(batch, db)
    conn = sqlite3.connect(db)
    row = conn.execute("SELECT last_fetch_status, failed_streak FROM job_sources "
                       "WHERE provider='shixiseng' AND source_job_id='inn_abc'").fetchone()
    conn.close()
    assert row[0] == "failed" and row[1] == 3
    plan = job_catalog.plan_sync(batch, db_path=db)
    assert plan["decisions"][0]["action"] == "skip_detail_failed_recently", "连续失败达上限应暂停"
    plan = job_catalog.plan_sync(batch, db_path=db, refresh_details=True, claim=False)
    assert plan["decisions"][0]["action"] == "fetch_detail", "显式刷新可恢复"
    source.fail_ids.clear()
    source.run_cycle(batch, db, refresh=True)
    job = job_catalog.get_job(
        job_catalog.plan_sync(batch, db_path=db, claim=False)["decisions"][0]["job_id"], db_path=db)
    assert job["jd_text"] == "量化JD", "失败恢复后详情应写入"


def test_access_failures_never_close_jobs():
    db = _fresh_db("no_close")
    batch = _batch(provider="shixiseng", source_job_id="inn_abc",
                   url="https://www.shixiseng.com/intern/inn_abc")
    job_catalog.commit_sync({"portal": "shixiseng", "status": "success"},
                            [dict(prepare(batch)[0], detail_status="ok", jd_text="JD")], db_path=db)
    job_id = prepare(batch)[0]  # noqa: F841
    prepared = job_catalog.prepare_item(batch[0])
    for error in ("HTTP 403", "HTTP 404", "HTTP 429", "timeout", "captcha", "login required", "parse failed"):
        job_catalog.commit_sync({"portal": "shixiseng", "status": "partial"},
                                [dict(prepared, detail_status="failed", detail_error=error)], db_path=db)
    job = job_catalog.get_job(prepared["job_id"], db_path=db)
    assert job["state"] == "open", "访问类失败不得推导关闭"
    conn = sqlite3.connect(db)
    states = conn.execute("SELECT DISTINCT source_state FROM job_sources").fetchall()
    conn.close()
    assert all(s[0] == "open" for s in states)


def prepare(items):
    return [job_catalog.prepare_item(i) for i in items]


def test_closed_and_reappear_keeps_job_id():
    db = _fresh_db("reappear")
    prepared = job_catalog.prepare_item(_batch(provider="shixiseng", source_job_id="inn_abc",
                                               url="https://www.shixiseng.com/intern/inn_abc")[0])
    job_catalog.commit_sync({"portal": "shixiseng", "status": "success"},
                            [dict(prepared, detail_status="ok", jd_text="JD")], db_path=db)
    conn = sqlite3.connect(db)
    conn.execute("UPDATE job_sources SET source_state='closed_by_source', closed_reason='岗位关闭', "
                 "closed_at='2026-09-01 00:00:00' WHERE job_id = ?", (prepared["job_id"],))
    conn.commit()
    conn.close()
    assert job_catalog.get_job(prepared["job_id"], db_path=db)["state"] == "closed"
    # 重现：恢复同一 job_id
    job_catalog.commit_sync({"portal": "shixiseng", "status": "success"}, [dict(prepared)], db_path=db)
    job = job_catalog.get_job(prepared["job_id"], db_path=db)
    assert job["state"] == "open" and job["job_id"] == prepared["job_id"]
    # 队列决策不受重现影响，也不会自动重投
    decision = job_catalog.update_decision(prepared["job_id"], {"favorite": 1}, db_path=db)
    assert decision["favorite"] == 1
    job_catalog.commit_sync({"portal": "shixiseng", "status": "success"}, [dict(prepared)], db_path=db)
    assert job_catalog.get_job(prepared["job_id"], db_path=db, include_private=True)["decision"]["favorite"] == 1


def test_expired_display_state():
    db = _fresh_db("expired")
    past = job_catalog.prepare_item(_batch(source_job_id="old")[0])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(past, detail_status="ok", deadline="2020-01-01")], db_path=db)
    assert job_catalog.get_job(past["job_id"], db_path=db)["state"] == "expired"
    future = job_catalog.prepare_item(_batch(source_job_id="new")[0])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(future, detail_status="ok", deadline="2099-01-01")], db_path=db)
    assert job_catalog.get_job(future["job_id"], db_path=db)["state"] == "open"
    unparsed = job_catalog.prepare_item(_batch(source_job_id="soon")[0])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(unparsed, detail_status="ok", deadline="ASAP")], db_path=db)
    job = job_catalog.get_job(unparsed["job_id"], db_path=db)
    assert job["state"] == "open" and job["deadline_date"] == "" and job["deadline_raw"] == "ASAP"


def test_concurrent_plans_share_single_detail_fetch():
    db = _fresh_db("concurrent")
    batch = _batch()
    plan_a = job_catalog.plan_sync(batch, db_path=db)
    plan_b = job_catalog.plan_sync(batch, db_path=db)
    in_flight = [d["action"] for d in plan_b["decisions"] if d["action"] == "skip_detail_in_flight"]
    assert len(in_flight) == len(batch), "并发 plan 必须为同一岗位共享租约"
    # 两个并发 commit 不得产生重复记录
    job_catalog.commit_sync({"portal": "tencent", "status": "success"}, plan_a["decisions"],
                            db_path=db, claim_token=plan_a["claim_token"])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"}, plan_b["decisions"],
                            db_path=db, claim_token=plan_b["claim_token"])
    conn = sqlite3.connect(db)
    count = conn.execute("SELECT COUNT(*) FROM job_sources").fetchone()[0]
    conn.close()
    assert count == len(batch)
    # 失败详情不缓存为成功
    failed = job_catalog.commit_sync(
        {"portal": "tencent", "status": "partial"},
        [dict(plan_a["decisions"][0], detail_status="failed", detail_error="HTTP 500")], db_path=db)
    assert failed["stats"]["failures"] == 1
    conn = sqlite3.connect(db)
    status = conn.execute("SELECT last_fetch_status FROM job_sources WHERE source_job_id='1001'").fetchone()[0]
    conn.close()
    assert status == "failed"


def test_queue_and_decisions_survive_resync():
    db = _fresh_db("queue")
    prepared = job_catalog.prepare_item(_batch(source_job_id="1001")[0])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(prepared, detail_status="ok", jd_text="JD")], db_path=db)
    job_catalog.update_decision(prepared["job_id"], {"favorite": 1, "disliked": 0}, db_path=db)
    job_catalog.queue_add(prepared["job_id"], resume_path="cv/main_x.pdf", db_path=db)
    before = job_catalog.get_job(prepared["job_id"], db_path=db, include_private=True)
    # 再次同步
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(prepared, detail_status=None)], db_path=db)
    after = job_catalog.get_job(prepared["job_id"], db_path=db, include_private=True)
    assert after["decision"]["favorite"] == 1
    assert after["decision"]["queue_status"] == before["decision"]["queue_status"]
    # 提交过的岗位不会被同步当作新岗位：新增计数为 0
    result = job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                                     [dict(prepared, detail_status=None)], db_path=db)
    assert result["stats"]["added"] == 0


def test_public_list_has_no_private_fields():
    db = _fresh_db("public")
    prepared = job_catalog.prepare_item(_batch()[0])
    job_catalog.commit_sync({"portal": "tencent", "status": "success"},
                            [dict(prepared, detail_status="ok", jd_text="JD")], db_path=db)
    job_catalog.update_decision(prepared["job_id"], {"favorite": 1}, db_path=db)
    public = job_catalog.list_jobs(db_path=db)
    item = public["items"][0]
    for forbidden in ("decision", "ranking", "notes", "resume_path", "queue_status", "favorite"):
        assert forbidden not in item
    private = job_catalog.list_jobs(db_path=db, include_private=True)
    assert private["items"][0]["decision"]["favorite"] == 1


# ---------------------------------------------------------------------------
# 迁移（R4）
# ---------------------------------------------------------------------------

def _legacy_fixtures(tmp: Path):
    seen = tmp / "seen_jobs.json"
    seen.write_text(json.dumps({"seen": {
        "tencent:1001": {"title": "数据分析实习生", "company": "腾讯",
                         "url": "https://careers.tencent.com/jobdesc.html?postId=1001",
                         "first_seen": "2026-08-01", "deadline": "2026-10-01", "location": "上海",
                         "fit": "high", "status": "ranked", "rank_score": 78,
                         "rank_verdict": "Strong Fit", "location_verdict": "PASS",
                         "language_gate": "PASS", "strengths": ["SQL 强"], "gaps": ["无风控经验"],
                         "rank_date": "2026-08-02", "custom_note": "扩展字段保留"},
        "shixiseng:inn_xyz": {"title": "量化研究实习生", "company": "某基金",
                              "url": "https://www.shixiseng.com/intern/inn_xyz",
                              "first_seen": "2026-08-03", "deadline": None, "location": "上海",
                              "fit": "unknown", "status": "new"},
    }}, ensure_ascii=False), encoding="utf-8")
    log = tmp / "apply_log.json"
    log.write_text(json.dumps({"applications": {
        "腾讯:数据分析实习生": {"portal": "tencent", "company": "腾讯", "title": "数据分析实习生",
                              "url": "https://careers.tencent.com/jobdesc.html?postId=1001",
                              "status": "submitted", "receipt": "已收到申请", "steps": ["a"],
                              "ts": "2026-08-05 10:00:00"},
    }}, ensure_ascii=False), encoding="utf-8")
    tracker = tmp / "tracker.csv"
    tracker.write_text(
        'date,company,sector,role,role_type,channel,status,contact_person,fit_rating,notes,'
        'cv_file,cover_letter_file,source,deadline\n'
        '"2026-08-06","某基金","金融","量化研究实习生","intern","shixiseng","applied","","80",'
        '"含引号, 逗号和""双引号""","cv.pdf","","https://www.shixiseng.com/intern/inn_xyz",""\n',
        encoding="utf-8")
    return seen, log, tracker


def test_migration_preview_apply_restore():
    from apply_bot import job_identity  # noqa: F401

    tmp = Path(tempfile.mkdtemp(prefix="oh-migrate-test-"))
    seen, log, tracker = _legacy_fixtures(tmp)
    old = (config.SEEN_JOBS_JSON, config.APPLY_LOG, config.TRACKER_CSV,
           config.APPLICATION_DB, config.STATE_DIR)
    config.SEEN_JOBS_JSON, config.APPLY_LOG, config.TRACKER_CSV = seen, log, tracker
    config.APPLICATION_DB = tmp / "job_search.db"
    config.STATE_DIR = tmp / "state"
    try:
        preview = migrate_legacy.migrate(mode="preview")
        assert preview["seen_imported"] == 2 and preview["rankings_imported"] == 1
        assert preview["tracker_rows"] == 1 and preview["applications_linked"] == 2
        assert not (tmp / "state" / "backups").exists(), "预览不得写业务备份目录"

        applied = migrate_legacy.migrate(mode="apply")
        assert applied["report_path"] and applied["backup"]
        again = migrate_legacy.migrate(mode="apply", backup=False)
        assert again["seen_imported"] == 0 and again.get("already_migrated") == 2, (
            "重复执行必须幂等（已迁移条目短路）")
        assert again["mapping"]["tencent:1001"], "映射仍需给出旧 key → job_id"

        jobs = job_catalog.list_jobs(db_path=config.APPLICATION_DB)
        assert jobs["total"] == 2
        apps = application_store.list_applications(config.APPLICATION_DB)
        assert len(apps) == 2 and all(a.get("job_id") for a in apps)
        job_id = applied["mapping"]["tencent:1001"]
        rank = job_catalog.get_job(job_id, db_path=config.APPLICATION_DB, include_private=True)["ranking"]
        assert rank["rank_score"] == 78 and rank["rank_status"] == "ranked"
        # 旧 JSON 扩展字段保留在审计事件里
        conn = sqlite3.connect(config.APPLICATION_DB)
        events = conn.execute("SELECT detail_json FROM job_events WHERE kind='legacy_entry'").fetchall()
        conn.close()
        assert any("custom_note" in e[0] for e in events)
        # 引号/逗号 CSV 备注完整保留
        fund = next(a for a in apps if a["company"] == "某基金")
        assert '含引号, 逗号和"双引号"' in fund["notes"], fund["notes"]
        # 恢复
        assert migrate_legacy.restore_backup(Path(applied["backup"])) == 0
    finally:
        config.SEEN_JOBS_JSON, config.APPLY_LOG, config.TRACKER_CSV, config.APPLICATION_DB, config.STATE_DIR = old
        shutil.rmtree(tmp, ignore_errors=True)


def test_migration_reports_corrupt_seen_explicitly():
    tmp = Path(tempfile.mkdtemp(prefix="oh-corrupt-"))
    seen = tmp / "seen_jobs.json"
    seen.write_text("{broken json", encoding="utf-8")
    old = (config.SEEN_JOBS_JSON, config.APPLICATION_DB, config.STATE_DIR)
    config.SEEN_JOBS_JSON = seen
    config.APPLICATION_DB = tmp / "db.sqlite"
    config.STATE_DIR = tmp / "state"
    try:
        report = migrate_legacy.migrate(mode="preview")
        assert report["problems"], "损坏数据必须显式报告"
        assert "无法解析" in report["problems"][0]
    finally:
        config.SEEN_JOBS_JSON, config.APPLICATION_DB, config.STATE_DIR = old
        shutil.rmtree(tmp, ignore_errors=True)


def _run_all() -> int:
    funcs = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, fn in funcs:
        try:
            fn()
            print(f"PASS {name}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            import traceback
            traceback.print_exc()
            print(f"FAIL {name}: {type(e).__name__}: {e}")
    print(f"\n=== {len(funcs) - failed} passed, {failed} failed ===")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(_run_all())
