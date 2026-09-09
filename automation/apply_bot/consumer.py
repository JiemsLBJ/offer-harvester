"""Real local consumer service: thin orchestration over the existing pipeline."""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import time
from pathlib import Path
from urllib.parse import urlsplit

from . import application_store, config, job_catalog, tasks
from . import consumer_materials as cm, consumer_profile as cp, consumer_store as cs
from .consumer_store import ConsumerError
from .portals import adapter_for_name

# Exact hosts: a domain appearing in a URL query is not a supported portal.
PORTALS = {"careers.tencent.com": "tencent", "jobs.bytedance.com": "bytedance",
           "job.xiaohongshu.com": "xiaohongshu", "jobs.bilibili.com": "bilibili",
           "www.shixiseng.com": "shixiseng", "shixiseng.com": "shixiseng"}
LABELS = {"queued": "等待准备", "assessing": "正在核对岗位条件", "generating": "正在生成简历",
          "materials_ready": "简历已准备", "manual_only": "简历已准备，去官网申请", "filling": "正在填写申请",
          "login_required": "需要你完成登录或验证", "reviewing": "等你检查申请", "checking": "正在检查当前表单",
          "review_ready": "检查完成，等你确认", "submitting": "正在提交", "submitted": "已投递",
          "submission_unknown": "提交结果还需要确认", "user_confirmed": "已投递 · 由你确认",
          "needs_update": "资料或岗位已更新", "interrupted": "准备过程已中断", "error": "准备尚未完成",
          "site_unavailable": "暂时无法继续填写"}
ACTIVE = {"queued", "assessing", "generating", "filling", "login_required", "checking", "submitting"}


def capability(job: dict) -> dict:
    sources = job.get("sources") or []
    supported = next((s for s in sources if PORTALS.get(urlsplit(s.get("url", "")).hostname or "")), None)
    source = supported or next((s for s in sources if urlsplit(s.get("url", "")).scheme in {"https", "http"}), {})
    url = source.get("url") or ""
    parts = urlsplit(url)
    portal = PORTALS.get(parts.hostname or "", "")
    supported = bool(portal and parts.scheme == "https" and not parts.username and parts.port in (None, 443))
    return {"fill_supported": supported, "portal": portal if supported else "manual",
            "url": url, "label": "辅助填写，提交前由你检查" if supported else "生成简历后，在官网自行申请",
            "validation": "适配器已接入；具体岗位需在浏览器中核对" if supported else "不支持自动填写"}


def job_or_error(job_id: str) -> dict:
    job = job_catalog.get_job(job_id)
    if not job:
        raise ConsumerError("没有找到这个岗位", 404)
    return job


def app_for_job(job: dict) -> dict | None:
    with cs.connect() as conn:
        row = conn.execute("SELECT id FROM applications WHERE job_id=? ORDER BY updated_at DESC LIMIT 1", (job["job_id"],)).fetchone()
    if row:
        return application_store.get_application(row[0])
    cap = capability(job)
    app_id = application_store.stable_application_id(cap["portal"], job["company"], job["title"], cap["url"])
    return application_store.get_application(app_id)


def application_view(app_id: str) -> dict:
    app = application_store.get_application(app_id)
    if not app:
        raise ConsumerError("没有找到这份申请", 404)
    prep = cs.preparation(app_id)
    attempt = cs.attempt(app_id)
    material = cs.material(prep["material_id"]) if prep and prep.get("material_id") else None
    current_profile = cp.current()
    job = job_catalog.get_job(prep["job_id"]) if prep else (job_catalog.get_job(app["job_id"]) if app.get("job_id") else None)
    stale = bool(material and (material["profile_version"] != current_profile["version"] or not job or material["job_version"] != cm.job_version(job)))
    if material and not stale:
        try:
            cs.checked_material_path(material)
        except ConsumerError:
            stale = True
    stage = (prep or {}).get("stage", app["status"])
    if prep and stage in ACTIVE and prep.get("task_id"):
        task = tasks.get_task(prep["task_id"])
        if task and task["status"] in {"failed", "interrupted"}:
            stage = "interrupted" if task["status"] == "interrupted" else "error"
            prep = {**prep, "message": task.get("error") or "准备尚未完成，请检查后继续"}
    if attempt:
        stage = {"attempting": "submitting", "unknown": "submission_unknown", "submitted": "submitted", "user_confirmed": "user_confirmed"}.get(attempt["outcome"], "submission_unknown")
        if attempt["outcome"] in {"submitted", "user_confirmed"} and app["status"] in {"interview", "offer", "hired", "rejected", "no_response", "offer_declined", "withdrawn"}:
            stage = app["status"]
    elif app["status"] in cs.TERMINAL:
        stage = "submission_unknown" if app["status"] == "submission_unknown" else app["status"]
    elif stale and stage not in ACTIVE:
        stage = "needs_update"
    review = None
    with cs.connect() as conn:
        row = conn.execute("SELECT id,state,expires_at,payload FROM consumer_reviews WHERE application_id=? ORDER BY expires_at DESC LIMIT 1", (app_id,)).fetchone()
        if row:
            detail = json.loads(row[3])
            review = {"id": row[0], "valid": row[1] == "issued" and row[2] > time.time() and not stale and not attempt,
                      "expires_at": row[2], "created_at": detail["created_at"], "issues": detail.get("issues", []),
                      "fields": detail.get("fields", []), "screenshot_url": f"/api/consumer/reviews/{row[0]}/screenshot"}
    legacy_labels = {"applied": "已投递（本机记录）", "filled": "已填写，等待审核", "drafted": "材料准备中", "discovered": "已保存岗位",
                     "interview": "面试", "offer": "已收到 Offer", "rejected": "未通过", "blocked": "需要处理", "withdrawn": "已撤回"}
    # Consumer pages receive no filesystem paths or raw stored profile snapshots.
    safe_app = {k: v for k, v in app.items() if k not in {"resume", "cover_letter", "steps"}}
    return {**safe_app, "stage": stage, "label": LABELS.get(stage, legacy_labels.get(stage, "查看申请记录")),
            "job": job, "material": cs.public_material(material), "assessment": (prep or {}).get("assessment"),
            "preparation": {k: v for k, v in (prep or {}).items() if k not in {"profile_snapshot", "fill_result"}},
            "review": review, "attempt": attempt, "stale": stale, "capability": capability(job) if job else None}


def context(job_id: str) -> dict:
    job = job_or_error(job_id)
    profile = cp.current()
    assessment, problem = None, ""
    try:
        assessment = cm.assess(job, profile["profile"])
    except ConsumerError as error:
        problem = str(error)
    app = app_for_job(job)
    return {"job": job, "capability": capability(job), "profile": profile,
            "job_version": cm.job_version(job), "assessment": assessment, "problem": problem,
            "application": application_view(app["id"]) if app else None}


def start_preparation(job_id: str, payload: dict) -> dict:
    if payload.get("acknowledged") is not True:
        raise ConsumerError("请先核对岗位条件与准备范围")
    scope = payload.get("scope")
    if scope not in {"materials", "prepare_and_fill"}:
        raise ConsumerError("请选择准备简历，或准备并填写")
    with cs.LOCK:
        job = job_or_error(job_id)
        profile = cp.current()
        if payload.get("profile_version") != profile["version"] or payload.get("job_version") != cm.job_version(job):
            raise ConsumerError("资料或岗位已更新，请重新核对后开始", 409)
        if profile["missing"]:
            raise ConsumerError("请先补充：" + "、".join(profile["missing"]))
        assessment = cm.assess(job, profile["profile"])
        cap = capability(job)
        if scope == "prepare_and_fill" and not cap["fill_supported"]:
            raise ConsumerError("这家公司暂不支持辅助填写，可以先生成简历后去官网申请")
        if not cap["url"]:
            raise ConsumerError("岗位缺少官网地址，请先更新岗位信息")
        filename = cm.filename_for(profile["profile"], job, str(payload.get("filename") or ""))
        app = app_for_job(job)
        if app:
            cs.ensure_unsubmitted(app)
            existing = cs.preparation(app["id"])
            if existing and existing.get("stage") in ACTIVE:
                task = tasks.get_task(existing.get("task_id", ""))
                if task and task["status"] in {"queued", "running"}:
                    return {"application_id": app["id"], "task": task}
        else:
            app = application_store.record_application(cap["portal"], job["company"], job["title"], cap["url"], "drafted", location=job.get("location", ""))
        with cs.connect() as conn:
            conn.execute("UPDATE applications SET job_id=? WHERE id=?", (job_id, app["id"]))
            conn.execute("UPDATE consumer_reviews SET state='expired' WHERE application_id=? AND state IN ('issued','reserved')", (app["id"],))
            conn.commit()
        old = cs.preparation(app["id"]) or {}
        reuse = None
        if old.get("material_id") and not payload.get("regenerate"):
            candidate = cs.material(old["material_id"])
            if candidate["profile_version"] == profile["version"] and candidate["job_version"] == cm.job_version(job) and candidate["filename"] == filename:
                try:
                    cs.checked_material_path(candidate)
                    reuse = candidate["id"]
                except ConsumerError:
                    pass
        run_id = cs.uid()
        cs.save_preparation(app["id"], {"job_id": job_id, "run_id": run_id, "scope": scope,
                            "profile_version": profile["version"], "job_version": cm.job_version(job),
                            "profile_snapshot": profile["profile"], "assessment": assessment,
                            "material_id": reuse, "filename": filename, "stage": "queued", "message": "准备请求已保存",
                            "authorized_at": cs.stamp(), "issues": [], "events": old.get("events", []), "task_id": ""})
        try:
            task = tasks.submit_task("prepare_application", {"application_id": app["id"], "run_id": run_id})
            cs.save_preparation(app["id"], {"task_id": task["id"]}, run_id=run_id)
        except Exception:
            cs.save_preparation(app["id"], {"stage": "interrupted", "message": "任务未能保存，请重试"}, run_id=run_id)
            raise
        return {"application_id": app["id"], "task": task}


def check_binding(app_id: str, run_id: str | None = None, *, require_material: bool = True) -> tuple[dict, dict, dict | None]:
    app = application_store.get_application(app_id)
    if not app:
        raise ConsumerError("申请不存在", 404)
    cs.ensure_unsubmitted(app)
    prep = cs.preparation(app_id)
    if not prep or (run_id and prep["run_id"] != run_id):
        raise ConsumerError("这次准备已失效，请查看最新申请", 409)
    job = job_or_error(prep["job_id"])
    if prep["profile_version"] != cp.current()["version"] or prep["job_version"] != cm.job_version(job):
        raise ConsumerError("资料或岗位已变化，旧材料和审核已失效，请重新生成", 409)
    value = cs.material(prep["material_id"]) if prep.get("material_id") else None
    if require_material:
        if not value:
            raise ConsumerError("请先准备简历", 409)
        cs.checked_material_path(value)
        if value["profile_version"] != prep["profile_version"] or value["job_version"] != prep["job_version"]:
            raise ConsumerError("材料版本不一致，请重新生成", 409)
    return app, prep, value


def run_preparation(params: dict, progress) -> dict:
    app_id, run_id = params["application_id"], params["run_id"]
    def update(stage, message, **extra):
        cs.event(app_id, stage, message, run_id=run_id, **extra)
        progress({"stage": stage, "message": message})
    try:
        app, prep, value = check_binding(app_id, run_id, require_material=False)
        job = job_or_error(prep["job_id"])
        update("assessing", "正在对照岗位正文和已确认资料")
        cm.assess(job, prep["profile_snapshot"])
        if not value:
            update("generating", "正在生成岗位简历，并检查单页排版和可提取文字")
            value = cm.generate(job, prep["profile_snapshot"], app_id, prep["filename"])
            check_binding(app_id, run_id, require_material=False)
            cs.save_preparation(app_id, {"material_id": value["id"]}, run_id=run_id)
        else:
            cs.checked_material_path(value)
        application_store.record_application(app["portal"], app["company"], app["title"], app["url"], "drafted", resume=value["path"])
        if prep["scope"] == "materials" or not capability(job)["fill_supported"]:
            update("manual_only" if not capability(job)["fill_supported"] else "materials_ready", "简历已保存，可以查看和下载")
            return {"application_id": app_id, "material_id": value["id"]}
        check_binding(app_id, run_id)
        job_catalog.queue_add(job["job_id"], resume_path=value["path"], resume_filename=value["filename"])
        # Ready is granted only after actual assessment, material validation and explicit scope consent.
        job_catalog.update_decision(job["job_id"], {"queue_status": "ready", "queue_reason": "已核对条件并授权本次准备与填写"})
        update("filling", "正在打开招聘网站，填写完成后会停下来等你检查")
        from . import job_tasks
        result = job_tasks.run_fill_job({"job_id": job["job_id"], "consumer_application_id": app_id, "consumer_run_id": run_id}, progress)
        check_binding(app_id, run_id)
        update("reviewing", "申请已填写，请打开原页面核对，再检查当前表单", issues=result.get("issues", []), fill_result=result)
        return {"application_id": app_id, "material_id": value["id"], **result}
    except Exception as error:
        try:
            if not cs.attempt(app_id):
                update("needs_update" if isinstance(error, ConsumerError) and error.status == 409 else "site_unavailable" if (cs.preparation(app_id) or {}).get("stage") in {"filling", "login_required"} else "error", str(error))
        except ConsumerError:
            pass
        raise


def request_review(app_id: str) -> dict:
    with cs.LOCK:
        _, prep, _ = check_binding(app_id)
        if prep["stage"] not in {"reviewing", "review_ready", "checking"} or prep["scope"] != "prepare_and_fill":
            raise ConsumerError("请先完成填写并保留申请页面", 409)
        cs.save_preparation(app_id, {"stage": "checking"}, run_id=prep["run_id"])
        task = tasks.submit_task("review_application", {"application_id": app_id, "run_id": prep["run_id"]})
        cs.save_preparation(app_id, {"task_id": task["id"]}, run_id=prep["run_id"])
        return {"task": task}


def request_submit(app_id: str, payload: dict) -> dict:
    if payload.get("acknowledged") is not True:
        raise ConsumerError("请先检查并明确确认这份申请")
    token = str(payload.get("review_id") or "")
    with cs.LOCK:
        _, prep, _ = check_binding(app_id)
        with cs.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute("SELECT * FROM consumer_reviews WHERE id=? AND application_id=?", (token, app_id)).fetchone()
            if not row or row["state"] != "issued" or row["expires_at"] <= time.time():
                raise ConsumerError("本次确认已使用或过期，请重新检查当前表单", 409)
            binding = json.loads(row["payload"])
            if binding.get("issues") or binding["run_id"] != prep["run_id"]:
                raise ConsumerError("表单还有待处理问题，请修改后重新检查", 409)
            conn.execute("UPDATE consumer_reviews SET state='reserved' WHERE id=?", (token,))
            conn.commit()
        try:
            task = tasks.submit_task("submit_application", {"application_id": app_id, "review_id": token, "run_id": prep["run_id"]})
        except Exception:
            with cs.connect() as conn:
                conn.execute("UPDATE consumer_reviews SET state='expired' WHERE id=?", (token,))
                conn.commit()
            raise
        cs.save_preparation(app_id, {"task_id": task["id"]}, run_id=prep["run_id"])
        return {"task": task}


def verify_result(app_id: str, payload: dict) -> dict:
    note = str(payload.get("note") or "").strip()
    if payload.get("acknowledged") is not True or not note or len(note) > 1000:
        raise ConsumerError("请填写你在官网核实的结果，并确认记录")
    cp.reject_sensitive(note)
    with cs.LOCK:
        app = application_store.get_application(app_id)
        prep = cs.preparation(app_id) or {}
        attempt = cs.attempt(app_id)
        if not app or not (attempt and attempt["outcome"] == "unknown" or prep.get("stage") in {"manual_only", "materials_ready"} and not attempt):
            raise ConsumerError("当前申请不需要记录人工核实结果", 409)
        record = {"note": note, "confirmed_at": cs.stamp(), "source": "user_reported"}
        with cs.connect() as conn:
            conn.execute("INSERT INTO consumer_submission_attempts VALUES(?,?,?,?) ON CONFLICT(application_id) DO UPDATE SET outcome=excluded.outcome,payload=excluded.payload",
                         (app_id, (attempt or {}).get("id", cs.uid()), "user_confirmed", cs.dumps(record)))
            conn.commit()
        from . import state, tracker
        state.record(app["portal"], app["company"], app["title"], app["url"], "submitted", resume=app.get("resume"), receipt="user_reported: " + note)
        tracker.upsert(app["company"], app["title"], portal=app["portal"], url=app["url"], cv_file=app.get("resume", ""), status="applied")
        return application_view(app_id)


def system_status() -> dict:
    checks = [{"name": "浏览器自动填写组件", "ok": bool(importlib.util.find_spec("playwright"))},
              {"name": "PDF 读取组件", "ok": bool(importlib.util.find_spec("pymupdf"))},
              {"name": "简历排版组件", "ok": bool(shutil.which("lualatex"))},
              {"name": "单页简历模板", "ok": (config.WORKSPACE / "cv" / "onepagecv.sty").is_file()},
              {"name": "照片读取组件", "ok": bool(importlib.util.find_spec("PIL"))},
              {"name": "Chrome 浏览器", "ok": any((Path(os.environ.get(k, ""))/"Google/Chrome/Application/chrome.exe").is_file() for k in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"]) or bool(shutil.which("google-chrome"))}]
    return {"checks": checks, "ready": all(c["ok"] for c in checks), "local_only": True,
            "message": "资料仅在本机处理，真实网站操作须由你启动，提交需逐岗位确认"}


def get(path: str):
    if path == "profile":
        return cp.current()
    if path == "system":
        return system_status()
    if path == "applications":
        return {"items": [application_view(a["id"]) for a in application_store.list_applications()]}
    if path == "materials":
        with cs.connect() as conn:
            rows = conn.execute("SELECT payload FROM consumer_materials ORDER BY rowid DESC").fetchall()
        return {"items": [cs.public_material(json.loads(r[0])) for r in rows]}
    if path.startswith("jobs/"):
        return context(path.removeprefix("jobs/"))
    if path.startswith("applications/"):
        return application_view(path.removeprefix("applications/"))
    raise ConsumerError("接口不存在", 404)


def post(path: str, payload: dict):
    if path == "profile":
        return cp.save(payload)
    if path == "imports":
        return cp.import_resume(payload)
    parts = path.split("/")
    if len(parts) == 3 and parts[0] == "jobs" and parts[2] == "prepare":
        return start_preparation(parts[1], payload)
    if len(parts) == 3 and parts[0] == "applications":
        if parts[2] == "review":
            return request_review(parts[1])
        if parts[2] == "submit":
            return request_submit(parts[1], payload)
        if parts[2] == "verify":
            return verify_result(parts[1], payload)
    raise ConsumerError("接口不存在", 404)


def file_resource(path: str) -> tuple[Path, str, str]:
    parts = path.split("/")
    if len(parts) == 3 and parts[0] == "materials" and parts[2] in {"file", "preview"}:
        value = cs.material(parts[1])
        pdf = cs.checked_material_path(value)
        return (pdf, "application/pdf", value["filename"]) if parts[2] == "file" else (pdf.parent / "preview.png", "image/png", "preview.png")
    if len(parts) == 3 and parts[0] == "reviews" and parts[2] == "screenshot":
        with cs.connect() as conn:
            row = conn.execute("SELECT payload FROM consumer_reviews WHERE id=?", (parts[1],)).fetchone()
        if row:
            value = json.loads(row[0])
            target = Path(value["screenshot"]).resolve()
            if target.is_relative_to((config.STATE_DIR / "consumer" / "reviews").resolve()) and target.is_file():
                return target, "image/png", "application.png"
    raise ConsumerError("文件不存在", 404)
