"""D2 isolated native API, material and single-submit regression. No portal network."""
from __future__ import annotations

import base64
import copy
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from apply_bot import config, consumer as flow, consumer_store as cs, consumer_profile as cp
from apply_bot import consumer_materials as cm, consumer_browser as cb, dashboard, job_catalog, tasks, model
REAL_SUBMIT_TASK = tasks.submit_task


def fixture_profile():
    facts = cp.empty_profile()
    facts.update(identity={"name": "林测试", "phone": "13800000000", "email": "fixture@example.org", "location": "上海"},
        education=[{"school": "测试大学", "major": "数字经济", "level": "硕士", "start": "2026-09", "end": "2028-06", "highlights": ["学习统计分析与计量经济学"]}],
        experience=[{"company": "隔离测试研究室", "role": "研究助理", "start": "2025-06", "end": "2025-09", "bullets": ["使用 Excel 整理公开数据，核对原始口径。", "协助整理行业研究材料。"]}],
        projects=[{"name": "城市消费数据分析", "role": "项目成员", "start": "2026-01", "end": "2026-06", "bullets": ["使用 Python 清洗公开数据并编写分析脚本。", "使用 SQL 汇总指标，检查数据重复和缺失。", "使用 Excel 制作图表并说明分析边界。"]}],
        skills={"programming": ["Python", "SQL"], "software": ["Excel"], "domain": ["数据分析"], "languages": ["英语阅读"]},
        availability={"start_date": "2026-10-01", "days_per_week": "3", "min_months": "4", "cities": ["上海"]},
        self_intro={"zh_200": "数字经济专业学生，具有公开数据整理与课程项目分析经历。"})
    return facts


def seed_job(source_id="d2-001", manual=False):
    item = {"provider": "tencent", "tenant": "_", "source_job_id": source_id,
        "url": f"https://example.org/jobs/{source_id}" if manual else f"https://careers.tencent.com/jobdesc.html?postId={source_id}",
        "company": "隔离测试公司", "title": "数据分析实习生", "location": "上海", "category": "实习",
        "jd_text": "使用 Python、SQL 和 Excel 分析数据，整理统计结果。每周至少4天，持续3个月。要求沟通清楚，如实说明个人经历。", "days_per_week": 4, "months": 3,
        "detail_status": "ok", "source_state": "open"}
    job_catalog.commit_sync({"portal": "tencent", "status": "success"}, [item])
    return job_catalog.get_job(job_catalog.prepare_item(item)["job_id"])


@contextmanager
def isolated(root: Path):
    state = root / "state"
    paths = dict(STATE_DIR=state, APPLICATION_DB=state/"jobs.db", PROFILE_JSON=root/"profile/profile.json",
        SUPPLEMENTAL_PROFILE_JSON=root/"profile/supplemental.json", CV_DIR=root/"cv", TRACKER_CSV=root/"tracker.csv",
        APPLY_LOG=state/"apply_log.json", CHROME_PROFILE_DIR=root/"chrome", EMAIL_DRAFT_DIR=state/"email_drafts",
        PROFILE_UPDATE_LOG=state/"profile_updates.json", SOURCE_RUN_LOG=state/"source_runs.jsonl", SEEN_JOBS_JSON=root/"seen_jobs.json")
    with patch.multiple(config, **paths), patch.object(tasks, "TASKS_PATH", state/"tasks.json"), patch.dict(os.environ, {"OH_QUIET_LOG": "1"}):
        yield


class ConsumerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="oh-d2-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.isolation = isolated(self.root)
        self.isolation.__enter__()
        self.addCleanup(self.isolation.__exit__, None, None, None)
        self.fake_task = patch.object(tasks, "submit_task", side_effect=lambda kind, params: {"id": cs.uid(), "kind": kind, "params": params, "status": "queued"})
        self.fake_task.start()
        self.addCleanup(self.fake_task.stop)
        self.profile = cp.save({"profile": fixture_profile(), "expected_version": cp.current()["version"], "confirmed": True})
        self.job = seed_job()

    def begin(self, scope="materials", job=None):
        job = job or self.job
        return flow.start_preparation(job["job_id"], {"scope": scope, "acknowledged": True, "profile_version": cp.current()["version"], "job_version": cm.job_version(job), "filename": "resume.pdf"})["application_id"]

    def fake_material(self, app_id):
        """Only a unit fixture; actual PDF compilation is tested separately."""
        prep = cs.preparation(app_id)
        folder = config.CV_DIR/"generated"/cs.uid()
        folder.mkdir(parents=True)
        target = folder/"resume.pdf"
        target.write_bytes(b"%PDF-1.4 unit fixture, never uploaded")
        value = {"id": cs.uid(), "application_id": app_id, "job_id": prep["job_id"], "filename": target.name, "path": str(target),
            "sha256": cs.file_hash(target), "profile_version": prep["profile_version"], "job_version": prep["job_version"], "validation": {}, "created_at": cs.stamp()}
        with cs.connect() as conn:
            conn.execute("INSERT INTO consumer_materials VALUES(?,?,?,?)", (value["id"], app_id, prep["job_id"], cs.dumps(value)))
            conn.commit()
        cs.save_preparation(app_id, {"material_id": value["id"], "stage": "reviewing", "fill_result": {"fields": ["姓名", "简历"]}})
        return value

    @contextmanager
    def fake_browser(self, receipt="fixture receipt"):
        page = Mock()
        adapter = Mock()
        adapter.verify.return_value = []
        adapter.is_logged_in.return_value = True
        adapter.wait_receipt.return_value = receipt
        @contextmanager
        def retained(_app):
            yield page, {"target_id": "unit-fixture", "session_id": "unit-fixture"}
        with patch.object(cb, "retained_page", retained), patch.object(cb, "adapter_for_name", return_value=adapter), patch.object(cb, "capture"), patch.object(cb, "fingerprint", return_value="unchanged") as fingerprint:
            yield adapter, fingerprint

    def review(self, app_id):
        run_id = cs.preparation(app_id)["run_id"]
        return cb.run_review({"application_id": app_id, "run_id": run_id}, lambda _: None)["review_id"]

    def test_import_is_unconfirmed_and_sensitive_rejected_before_disk(self):
        before = cp.current()["version"]
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>林草稿 fixture@example.org 13800000000 教育背景</w:t></w:r></w:p></w:body></w:document>')
        result = cp.import_resume({"filename": "fixture.docx", "content_base64": base64.b64encode(stream.getvalue()).decode()})
        self.assertEqual(cp.current()["version"], before)
        self.assertEqual(result["status"], "needs_confirmation")
        with self.assertRaises(cs.ConsumerError): cp.reject_sensitive("110101" + "20000101" + "0017")
        with self.assertRaises(cs.ConsumerError): cp.import_resume({"filename": "../x.docx", "content_base64": "AA=="})
        with self.assertRaises(cs.ConsumerError): cp.extract_document(b"not pdf", ".pdf")

    def test_confirmed_profile_updates_native_model_and_conflicts(self):
        new = copy.deepcopy(self.profile["profile"])
        new["identity"]["name"] = "林更新"
        cp.save({"profile": new, "expected_version": self.profile["version"], "confirmed": True})
        self.assertEqual(model.load_profile()["identity"]["name"], "林更新")
        self.assertEqual(model.load_profile()["availability"]["days_per_week"], "3")
        with self.assertRaises(cs.ConsumerError): cp.save({"profile": new, "expected_version": self.profile["version"], "confirmed": True})
        with self.assertRaises(cs.ConsumerError): cp.save({"profile": new, "expected_version": cp.current()["version"], "confirmed": False})

    def test_malformed_facts_and_days_rejected(self):
        for change in [{"availability": {"days_per_week": "3.5"}}, {"projects": [{"bullets": [{}]}]}, {"self_intro": {"zh_200": {}}}]:
            with self.subTest(change=change), self.assertRaises(cs.ConsumerError):
                cp.save({"profile": {**self.profile["profile"], **change}, "expected_version": self.profile["version"], "confirmed": True})

    def test_assessment_is_grounded_and_freshness_not_version_change(self):
        assessment = cm.assess(self.job, self.profile["profile"])
        self.assertTrue(any(r["verdict"] == "mismatch" for r in assessment["rows"]))
        revised = copy.deepcopy(self.job)
        revised["sources"][0]["last_seen_at"] = "2099-01-01"
        self.assertEqual(cm.job_version(self.job), cm.job_version(revised))
        revised["jd_text"] += " 必须有 Java 经验"
        self.assertNotEqual(cm.job_version(self.job), cm.job_version(revised))
        self.assertEqual(next(r for r in cm.assess(revised, self.profile["profile"])["rows"] if r["requirement"] == "Java")["verdict"], "unknown")

    def test_manual_portal_never_fills(self):
        job = seed_job("manual", manual=True)
        self.assertFalse(flow.capability(job)["fill_supported"])
        with self.assertRaises(cs.ConsumerError): self.begin("prepare_and_fill", job)
        app_id = self.begin(job=job)
        value = self.fake_material(app_id)
        with patch("apply_bot.job_tasks.run_fill_job") as fill:
            flow.run_preparation({"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"]}, lambda _: None)
            fill.assert_not_called()
        self.assertEqual(flow.application_view(app_id)["stage"], "manual_only")
        self.assertEqual(cs.material(value["id"])["sha256"], value["sha256"])

    def test_profile_change_invalidates_binding_and_preserves_material(self):
        app_id = self.begin()
        material = self.fake_material(app_id)
        changed = copy.deepcopy(self.profile["profile"])
        changed["identity"]["name"] = "林改名"
        cp.save({"profile": changed, "expected_version": self.profile["version"], "confirmed": True})
        with self.assertRaises(cs.ConsumerError): flow.check_binding(app_id)
        self.assertEqual(flow.application_view(app_id)["stage"], "needs_update")
        self.assertEqual(cs.material(material["id"])["profile_version"], self.profile["version"])

    def test_file_tampering_stops_before_browser(self):
        app_id = self.begin()
        material = self.fake_material(app_id)
        Path(material["path"]).write_bytes(b"replaced")
        with self.assertRaises(cs.ConsumerError): flow.check_binding(app_id)
        with self.assertRaises(cs.ConsumerError): flow.file_resource(f"materials/{material['id']}/file")

    def test_submit_twice_is_one_external_call_and_cannot_restart(self):
        app_id = self.begin("prepare_and_fill")
        self.fake_material(app_id)
        with self.fake_browser() as (adapter, _):
            token = self.review(app_id)
            flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
            with self.assertRaises(cs.ConsumerError): flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
            params = {"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"], "review_id": token}
            cb.run_submit(params, lambda _: None)
            with self.assertRaises(cs.ConsumerError): cb.run_submit(params, lambda _: None)
            adapter.submit.assert_called_once()
        self.assertEqual(flow.application_view(app_id)["stage"], "submitted")
        with self.assertRaises(cs.ConsumerError): self.begin()

    def test_changed_form_and_expired_review_do_not_submit(self):
        app_id = self.begin("prepare_and_fill")
        self.fake_material(app_id)
        with self.fake_browser() as (adapter, fingerprint):
            token = self.review(app_id)
            flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
            fingerprint.return_value = "edited"
            with self.assertRaises(cs.ConsumerError): cb.run_submit({"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"], "review_id": token}, lambda _: None)
            adapter.submit.assert_not_called()
            self.assertIsNone(cs.attempt(app_id))
            token = self.review(app_id)
            with cs.connect() as conn:
                conn.execute("UPDATE consumer_reviews SET expires_at=0 WHERE id=?", (token,)); conn.commit()
            with self.assertRaises(cs.ConsumerError): flow.request_submit(app_id, {"review_id": token, "acknowledged": True})

    def test_missing_receipt_locked_across_restart_and_manual_verification(self):
        app_id = self.begin("prepare_and_fill")
        self.fake_material(app_id)
        with self.fake_browser(receipt=None) as (adapter, _):
            token = self.review(app_id)
            flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
            cb.run_submit({"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"], "review_id": token}, lambda _: None)
            adapter.submit.assert_called_once()
        cs.recover()
        self.assertEqual(flow.application_view(app_id)["stage"], "submission_unknown")
        with self.assertRaises(cs.ConsumerError): self.begin()
        result = flow.verify_result(app_id, {"acknowledged": True, "note": "本地测试官网显示已投递，人工核实"})
        self.assertEqual(result["stage"], "user_confirmed")

    def test_restart_never_resumes_active_action(self):
        app_id = self.begin()
        cs.recover()
        self.assertEqual(flow.application_view(app_id)["stage"], "interrupted")

    def test_task_disk_failure_is_not_a_queued_action(self):
        with patch.object(tasks, "_tasks", {}), patch.object(tasks, "_persist", side_effect=OSError("test disk full")):
            with self.assertRaises(OSError): REAL_SUBMIT_TASK("prepare_application", {"application_id": "fixture", "run_id": "fixture"})
            self.assertEqual(tasks._tasks, {})

    def test_competing_confirmation_requests_reserve_once(self):
        from concurrent.futures import ThreadPoolExecutor
        app_id = self.begin("prepare_and_fill")
        self.fake_material(app_id)
        with self.fake_browser():
            token = self.review(app_id)
        def reserve(_):
            try:
                flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
                return "accepted"
            except cs.ConsumerError:
                return "rejected"
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(reserve, [1,2])), ["accepted", "rejected"])

    def test_post_click_exception_remains_locked(self):
        app_id = self.begin("prepare_and_fill")
        self.fake_material(app_id)
        with self.fake_browser() as (adapter, _):
            token = self.review(app_id)
            flow.request_submit(app_id, {"review_id": token, "acknowledged": True})
            adapter.submit.side_effect = TimeoutError("test disconnect after external click")
            with self.assertRaises(TimeoutError): cb.run_submit({"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"], "review_id": token}, lambda _: None)
            adapter.submit.assert_called_once()
        cs.recover()
        self.assertEqual(cs.attempt(app_id)["outcome"], "unknown")
        with self.assertRaises(cs.ConsumerError): self.begin()

    def test_private_api_origins_and_public_mode(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), dashboard.DashboardHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        def get(path, origin="http://127.0.0.1:4173"):
            request = urllib.request.Request(base + path, headers={"Origin": origin})
            try:
                with urllib.request.urlopen(request, timeout=5) as r: return r.status, r.read()
            except urllib.error.HTTPError as e: return e.code, e.read()
        self.assertEqual(get("/api/consumer/profile")[0], 200)
        self.assertEqual(get("/api/consumer/profile", "http://evil.example")[0], 403)
        self.assertEqual(get("/api/consumer/profile", "http://127.0.0.1:9999")[0], 403)
        public = get("/api/jobs")[1]
        self.assertNotIn(b"fixture@example.org", public)
        with patch.object(dashboard, "PUBLIC_MODE", True): self.assertEqual(get("/api/consumer/profile")[0], 404)

    @unittest.skipUnless(os.environ.get("OH_TEST_PDF") == "1", "Set OH_TEST_PDF=1 to compile the real one-page PDF")
    def test_real_pdf_render_and_text(self):
        app_id = self.begin()
        flow.run_preparation({"application_id": app_id, "run_id": cs.preparation(app_id)["run_id"]}, lambda _: None)
        view = flow.application_view(app_id)
        self.assertEqual(view["stage"], "materials_ready")
        material = cs.material(view["material"]["id"])
        self.assertEqual(material["validation"]["pages"], 1)
        text = cp.extract_document(Path(material["path"]).read_bytes(), ".pdf")
        self.assertIn("fixture@example.org", text)
        if os.environ.get("OH_TEST_EVIDENCE"):
            import shutil
            out = Path(os.environ["OH_TEST_EVIDENCE"]); out.mkdir(parents=True, exist_ok=True)
            shutil.copy2(material["path"], out/"fixture-resume.pdf")
            shutil.copy2(Path(material["path"]).parent/"preview.png", out/"fixture-resume.png")


if __name__ == "__main__":
    unittest.main(verbosity=2)
