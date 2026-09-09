"""固定任务类型的执行体（R7）。

run_fill_job：经队列授权的单岗位「上传 + 自动填写」，结束时保留可见 Chrome
供人工审核。绝不点击最终提交。

run_refresh_source：从来源页触发一次允许的来源刷新——调用真实的 sync_seen
两阶段管线（bun run automation/sync_seen.ts），只传固定参数。
"""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable

from . import browser_session, config, job_catalog, state
from .application_store import record_application
from .browser import launch
from .job_catalog import clean_text
from .portals import adapter_for_url
from .portals.base import Blocked, JobInfo

SYNC_SEEN_PATH = config.AUTOMATION_DIR / "sync_seen.ts"
ALLOWED_REFRESH_SOURCES = {"shixiseng", "tencent", "linkedin", "freehire", "hotjob", "company"}


def run_fill_job(params: dict[str, Any], progress: Callable[[str], None]) -> dict[str, Any]:
    from . import form_learning, materials, model
    from .browser import wait_for_login

    job_id = str(params.get("job_id") or "")
    job = job_catalog.get_job(job_id, include_private=True)
    if job is None:
        raise ValueError(f"目录中不存在岗位 {job_id}")
    decision = job.get("decision") or {}
    url = next((s["url"] for s in job.get("sources") or [] if s.get("url")), "")
    consumer_id = params.get("consumer_application_id")
    consumer_run = params.get("consumer_run_id")
    # A consumer binding owns its selected source and frozen, confirmed facts.
    from . import consumer, consumer_store
    existing = consumer.app_for_job(job)
    if existing:
        consumer_store.ensure_unsubmitted(existing)
    if existing and consumer_store.preparation(existing["id"]) and not consumer_id:
        raise ValueError("请从这份申请的准备页面继续，以使用当前材料和授权")
    if consumer_id:
        bound_app, preparation, bound_material = consumer.check_binding(consumer_id, consumer_run)
        if preparation["job_id"] != job_id or preparation["scope"] != "prepare_and_fill":
            raise ValueError("申请与填写授权不一致")
        url = bound_app["url"]
        profile_facts = preparation["profile_snapshot"]
    else:
        profile_facts = model.load_profile()
    if not url:
        raise ValueError("该岗位没有可用的来源 URL")
    adapter = adapter_for_url(url)
    if adapter is None:
        raise ValueError(f"该站点暂无投递适配器，不能自动填写: {url}")

    queue_status = decision.get("queue_status") or ""
    if queue_status not in {"ready", "filling"}:
        raise ValueError(
            f"队列状态为 {queue_status or '未入队'}，不满足自动填写条件"
            f"（{decision.get('queue_reason') or '先完成评估与定向材料绑定'}）")
    resume_raw = clean_text(decision.get("resume_path"))
    if not resume_raw:
        raise ValueError("尚未绑定岗位定向简历")
    resume_path = Path(resume_raw)
    if not resume_path.is_absolute():
        resume_path = (config.WORKSPACE / resume_path).resolve()
    if not resume_path.exists():
        raise ValueError(f"绑定的定向简历不存在: {resume_path.name}")

    upload_name = clean_text(decision.get("resume_filename")) or None
    prepared_resume = materials.prepare_upload_file(resume_path.resolve(), upload_name)
    if consumer_id and consumer_store.file_hash(prepared_resume) != bound_material["sha256"]:
        raise ValueError("上传文件与本次确认材料不一致")
    progress(f"定向简历就绪: {prepared_resume.name}")

    company = job.get("company") or ""
    title = job.get("title") or ""
    job_catalog.update_decision(job_id, {"queue_status": "filling"}, db_path=None)
    progress(f"启动可见 Chrome（{adapter.name}）")
    playwright = None
    try:
        profile = config.CHROME_PROFILE_DIR
        playwright, context, page = launch(profile_dir=profile, headless=False, retain_on_exit=True)
        page.set_default_timeout(config.ELEMENT_TIMEOUT_MS)
        session = getattr(playwright, "session", None)
        def register(app_id):
            if session:
                cdp = context.new_cdp_session(page)
                try:
                    target_id = cdp.send("Target.getTargetInfo")["targetInfo"]["targetId"]
                finally:
                    cdp.detach()
                browser_session.register_tab(session_id=str(session["session_id"]), target_id=target_id,
                    url=url, job_id=job_id, application_id=app_id, tab_key=f"application:{app_id}")
        if consumer_id:
            register(consumer_id)

        home = adapter.home_url or adapter.login_url
        if home:
            page.goto(home, wait_until="domcontentloaded", timeout=config.NAV_TIMEOUT_MS)
        if not adapter.is_logged_in(page):
            if consumer_id:
                consumer_store.event(consumer_id, "login_required", "请在打开的浏览器中完成登录或验证", run_id=consumer_run)
            progress("需要登录：请在浏览器窗口完成扫码/验证码（最长等待 10 分钟）")
            if adapter.login_url:
                page.goto(adapter.login_url, wait_until="domcontentloaded", timeout=config.NAV_TIMEOUT_MS)
            wait_for_login(context, page, adapter.is_logged_in, adapter.login_hint())

        progress("打开岗位页并核验公司/岗位")
        job_info: JobInfo = adapter.open_job(page, url)
        if consumer_id and (not job_info.company or not job_info.title):
            raise Blocked("页面无法核实公司或岗位，请在官网人工处理", portal=adapter.name)
        if company and job_info.company and company not in job_info.company:
            raise Blocked(f"公司不匹配：期望 {company}，页面 {job_info.company}", portal=adapter.name)
        if title and job_info.title and title not in job_info.title:
            raise Blocked(f"岗位名不匹配：期望 {title}，页面 {job_info.title}", portal=adapter.name)
        if consumer_id:
            # Keep the catalog identity even when a portal returns a redirect URL.
            job_info.company, job_info.title, job_info.url = company, title, url
        adapter.open_apply_form(page, job_info)
        if not adapter.is_logged_in(page):
            if consumer_id:
                consumer_store.event(consumer_id, "login_required", "申请表需要登录或验证，请在原页面完成", run_id=consumer_run)
            wait_for_login(context, page, adapter.is_logged_in, adapter.login_hint())

        progress("上传定向简历并自动填写")
        steps = ["打开申请表"]
        if consumer_id:
            consumer.check_binding(consumer_id, consumer_run)
            consumer_store.event(consumer_id, "filling", "正在上传本次简历并填写已确认资料", run_id=consumer_run)
        fields = adapter.fill_form(page, job_info, profile_facts, prepared_resume)
        learned_filled = form_learning.fill_learned_fields(page, adapter.name, profile_facts)
        if consumer_id:
            consumer.check_binding(consumer_id, consumer_run)
        if learned_filled:
            fields.extend(f"历史补充:{label}" for label in learned_filled)
        fields = list(dict.fromkeys(fields))
        steps.append("填写:" + ",".join(fields) if fields else "填写")
        issues = adapter.verify(page, job_info)
        if issues:
            steps.append("校验:" + "; ".join(issues))
        try:
            from .portals.base import dump_form_snapshot

            snapshot = dump_form_snapshot(page)
            learned = form_learning.learn_snapshot(
                snapshot, portal=adapter.name, url=job_info.url, company=job_info.company,
                title=job_info.title, profile=profile_facts, issues=issues,
            )
            steps.append(f"表单学习:{learned['learned']}字段,缺资料{learned['missing']},待映射{learned['unmapped']}")
        except Exception as learn_error:
            progress(f"表单学习未完成: {learn_error}")

        record = state.record(adapter.name, job_info.company, job_info.title, job_info.url,
                              "filled", resume=str(prepared_resume), steps=steps)
        # 关联回目录
        app_row = record_application(
            adapter.name, job_info.company, job_info.title, job_info.url, "filled",
            resume=str(prepared_resume), steps=steps,
        )
        with job_catalog.connect() as conn:
            conn.execute("UPDATE applications SET job_id = ? WHERE id = ?", (job_id, app_row["id"]))
            conn.commit()
        shot = config.STATE_DIR / f"fill_{adapter.name}_{time.strftime('%Y%m%d_%H%M%S')}.png"
        from .consumer_browser import capture
        capture(page, shot)
        progress(f"填写完成，截图 {shot.name}")

        if session:
            try:
                register(app_row["id"])
            except Exception as register_error:
                progress(f"标签页映射登记失败: {register_error}")

        job_catalog.update_decision(
            job_id, {"queue_status": "reviewing",
                     "queue_reason": "已填写完成，等待人工审核；提交需另行确认"},
            db_path=None,
        )
        return {
            "application_id": app_row["id"],
            "company": job_info.company,
            "title": job_info.title,
            "resume": prepared_resume.name,
            "issues": issues,
            "fields": fields,
            "screenshot": str(shot),
            "browser_retained": True,
        }
    except Exception:
        # 失败可回滚：队列退回 ready 并记录原因（blocked 时保留页面供人工检查）。
        try:
            job_catalog.update_decision(
                job_id, {"queue_status": "ready",
                         "queue_reason": "上次自动填写未完成；可重新发起（页面可能保留在常驻 Chrome）"},
                db_path=None,
            )
        except Exception:
            pass
        raise
    finally:
        if playwright is not None:
            try:
                playwright.stop()  # 只断开自动化；Chrome 继续保留
            except Exception:
                pass


def run_refresh_source(params: dict[str, Any], progress: Callable[[str], None]) -> dict[str, Any]:
    source = str(params.get("source") or "")
    keyword = str(params.get("keyword") or "数据分析")
    location = str(params.get("location") or "上海")
    if source not in ALLOWED_REFRESH_SOURCES:
        raise ValueError(f"来源 {source} 不在允许列表中")
    command = ["bun", "run", str(SYNC_SEEN_PATH), "--sources", source,
               "--keyword", keyword, "--location", location, "--write"]
    progress(f"运行来源刷新: {source}（关键词 {keyword}）")
    proc = subprocess.run(command, cwd=str(config.AUTOMATION_DIR), capture_output=True,
                          text=True, encoding="utf-8", errors="replace", timeout=600)
    tail = "\n".join((proc.stdout or "").strip().splitlines()[-12:])
    if proc.returncode != 0:
        raise RuntimeError(f"sync_seen 退出码 {proc.returncode}: {(proc.stderr or tail)[-500:]}")
    return {"output_tail": tail, "source": source, "partial": False}
