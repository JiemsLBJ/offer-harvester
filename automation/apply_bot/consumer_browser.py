"""Reconnect to the retained, exact target; review and submit through confirm.py."""
from __future__ import annotations

import json
import time
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from urllib.parse import urlsplit

from . import application_store, browser_session, config, state, tracker
from . import consumer, consumer_store as cs
from .confirm import ConfirmContext, confirm_web
from .consumer_profile import ID_NUMBER
from .consumer_store import ConsumerError
from .portals import adapter_for_name
from .portals.base import JobInfo


@contextmanager
def retained_page(app: dict):
    tab = browser_session.find_tab(application_id=app["id"])
    if not tab:
        raise ConsumerError("没有找到保留的申请页面，请先完成填写", 409)
    session = next((s for s in browser_session._load_registry() if s.get("session_id") == tab.get("session_id")), None)
    if not session or not browser_session.verify_session(session):
        raise ConsumerError("原浏览器已关闭或不可连接，请重新准备；不会猜测原表单内容", 409)
    if browser_session.check_tab(tab["target_id"], tab["session_id"])["state"] != "open":
        raise ConsumerError("原申请标签页已关闭，请重新准备", 409)
    from playwright.sync_api import sync_playwright
    p = sync_playwright().start()
    try:
        browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{session['port']}", timeout=15000)
        found = None
        for context in browser.contexts:
            for page in context.pages:
                client = context.new_cdp_session(page)
                try:
                    info = client.send("Target.getTargetInfo")["targetInfo"]
                    if info["targetId"] == tab["target_id"]:
                        found = page
                finally:
                    client.detach()
        if found is None:
            raise ConsumerError("无法定位原申请标签页，请重新准备", 409)
        source_host = urlsplit(app["url"]).hostname
        if urlsplit(found.url).hostname != source_host:
            raise ConsumerError("当前页面已离开原招聘网站，请回到申请表后再检查", 409)
        yield found, {"session_id": session["session_id"], "target_id": tab["target_id"], "created_at": session["created_at"]}
    finally:
        p.stop()  # disconnect only; the user's Chrome stays open


def fingerprint(page) -> str:
    values = []
    for frame in page.frames:
        values.append(frame.evaluate("""() => ({url: location.href,
          text: document.body?.innerText || '',
          fields: Array.from(document.querySelectorAll('input,textarea,select')).map(e => ({
            name:e.name,id:e.id,type:e.type,value:e.type==='password'?'[private]':e.value,
            checked:e.checked,files:e.files?Array.from(e.files).map(f=>({name:f.name,size:f.size,modified:f.lastModified})):[]
          }))})"""))
    # Field values stay in memory for hashing; no answers are persisted in the review.
    return cs.digest(values)


def capture(page, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    # Never persist a visible ID number or password in the screenshot.
    page.evaluate("""() => document.querySelectorAll('input,textarea').forEach(e => {
      if(e.type==='password' || /身份证|证件号|id.?card/i.test([e.name,e.id,e.placeholder,e.getAttribute('aria-label')].join(' ')) || /[1-9]\\d{5}(19|20)\\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])\\d{3}[0-9Xx]/.test(e.value)) e.setAttribute('data-oh-private','1');
    })""")
    try:
        page.screenshot(path=str(target), full_page=True,
                        mask=[page.locator('[data-oh-private="1"]'), page.get_by_text(ID_NUMBER), page.locator('iframe')])
    finally:
        page.evaluate("() => document.querySelectorAll('[data-oh-private]').forEach(e=>e.removeAttribute('data-oh-private'))")


def confirmation_context(app: dict, material: dict, fields: list[str]) -> ConfirmContext:
    return ConfirmContext(portal=app["portal"], job_title=app["title"], company=app["company"], url=app["url"],
                          resume=material["filename"], fields=fields, notes=["仅本次申请、当前材料与当前表单有效；不会自动重试提交"])


def run_review(params: dict, progress) -> dict:
    app_id, run_id = params["application_id"], params["run_id"]
    try:
        app, prep, material = consumer.check_binding(app_id, run_id)
        if prep["scope"] != "prepare_and_fill" or prep.get("stage") not in {"checking", "reviewing", "review_ready"}:
            raise ConsumerError("该申请尚未完成填写", 409)
        adapter = adapter_for_name(app["portal"])
        if not adapter:
            raise ConsumerError("这个招聘网站需要你在官网自行申请")
        with retained_page(app) as (page, identity):
            issues = adapter.verify(page, JobInfo(app["title"], app["company"], app["url"]))
            if not adapter.is_logged_in(page):
                issues = [*issues, "请在招聘网站完成登录或验证"]
            token = cs.uid()
            path = config.STATE_DIR / "consumer" / "reviews" / token / "application.png"
            capture(page, path)
            fields = (prep.get("fill_result") or {}).get("fields", [])
            binding = {"run_id": run_id, "material_id": material["id"], "file_hash": material["sha256"],
                       "profile_version": prep["profile_version"], "job_version": prep["job_version"],
                       "page_identity": identity, "page_fingerprint": fingerprint(page), "screenshot": str(path),
                       "created_at": cs.stamp(), "issues": issues, "fields": fields,
                       "context": asdict(confirmation_context(app, material, fields))}
            with cs.LOCK:
                consumer.check_binding(app_id, run_id)
                with cs.connect() as conn:
                    conn.execute("UPDATE consumer_reviews SET state='expired' WHERE application_id=? AND state IN ('issued','reserved')", (app_id,))
                    conn.execute("INSERT INTO consumer_reviews VALUES(?,?,?,?,?)", (token, app_id, "issued", time.time()+300, cs.dumps(binding)))
                    conn.commit()
                cs.event(app_id, "review_ready", "当前表单已检查；请先处理问题" if issues else "当前表单已检查，确认只在 5 分钟内对这份材料有效", run_id=run_id, issues=issues)
            progress({"stage": "review_ready", "message": "检查结果与当前页面截图已保存"})
            return {"application_id": app_id, "review_id": token, "issues": issues}
    except Exception as error:
        try:
            cs.event(app_id, "reviewing", "检查未完成：" + str(error), run_id=run_id)
        except ConsumerError:
            pass
        raise


def run_submit(params: dict, progress) -> dict:
    app_id, token, run_id = params["application_id"], params["review_id"], params["run_id"]
    clicked = False
    try:
        app, prep, material = consumer.check_binding(app_id, run_id)
        with cs.connect() as conn:
            row = conn.execute("SELECT * FROM consumer_reviews WHERE id=? AND application_id=?", (token, app_id)).fetchone()
        if not row or row["state"] != "reserved" or row["expires_at"] <= time.time():
            raise ConsumerError("确认已过期或使用，请重新检查当前表单", 409)
        binding = json.loads(row["payload"])
        adapter = adapter_for_name(app["portal"])
        if not adapter:
            raise ConsumerError("该招聘网站不能自动提交")
        with retained_page(app) as (page, identity):
            job = JobInfo(app["title"], app["company"], app["url"])
            if binding["page_identity"] != identity or binding["page_fingerprint"] != fingerprint(page):
                raise ConsumerError("表单或浏览器已变化，本次未提交，请重新检查", 409)
            issues = adapter.verify(page, job)
            if issues or not adapter.is_logged_in(page):
                raise ConsumerError("当前表单仍需处理或登录已失效，本次未提交", 409)
            current_context = confirmation_context(app, material, binding["fields"])
            if not confirm_web(current_context, ConfirmContext(**binding["context"]), acknowledged=row["state"] == "reserved"):
                raise ConsumerError("提交对象或材料与确认内容不一致，本次未提交", 409)
            with cs.LOCK:
                consumer.check_binding(app_id, run_id)
                if material["id"] != binding["material_id"] or material["sha256"] != binding["file_hash"]:
                    raise ConsumerError("材料已改变，本次未提交", 409)
                with cs.connect() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    changed = conn.execute("UPDATE consumer_reviews SET state='consumed' WHERE id=? AND state='reserved' AND expires_at>?", (token, time.time())).rowcount
                    if changed != 1:
                        raise ConsumerError("本次确认已使用或过期", 409)
                    conn.execute("INSERT INTO consumer_submission_attempts VALUES(?,?,?,?)", (app_id, cs.uid(), "attempting", cs.dumps({"attempted_at": cs.stamp(), "material_id": material["id"], "review_id": token})))
                    conn.execute("UPDATE applications SET status='submission_unknown',updated_at=? WHERE id=?", (cs.stamp(), app_id))
                    conn.execute("UPDATE job_decisions SET queue_status='submission_unknown' WHERE job_id=?", (prep["job_id"],))
                    conn.commit()
                # Write the legacy lock before the external click too. Persistence failure stops here.
                state.record(app["portal"], app["company"], app["title"], app["url"], "submission_unknown", resume=material["path"], steps=["已确认本次提交，结果待核实"])
                cs.event(app_id, "submitting", "已按你对这份申请的确认开始提交", run_id=run_id)
            progress({"stage": "submitting", "message": "正在提交这份申请"})
            clicked = True
            adapter.submit(page, job)
            receipt = adapter.wait_receipt(page, job)
            outcome = "submitted" if receipt else "unknown"
            with cs.connect() as conn:
                conn.execute("UPDATE consumer_submission_attempts SET outcome=?,payload=? WHERE application_id=?",
                             (outcome, cs.dumps({"attempted_at": cs.stamp(), "material_id": material["id"], "receipt": receipt}), app_id))
                conn.commit()
            state.record(app["portal"], app["company"], app["title"], app["url"], "submitted" if receipt else "submission_unknown", resume=material["path"], receipt=receipt,
                         error=None if receipt else "未收到明确回执，不会自动重试")
            job_catalog_status = "submitted" if receipt else "submission_unknown"
            from . import job_catalog
            job_catalog.update_decision(prep["job_id"], {"queue_status": job_catalog_status})
            if receipt:
                tracker.upsert(app["company"], app["title"], portal=app["portal"], url=app["url"], cv_file=material["path"], status="applied")
            cs.event(app_id, job_catalog_status, "已收到招聘网站回执" if receipt else "提交结果需要核实，不会自动重试", run_id=run_id)
            return {"application_id": app_id, "receipt": receipt, "outcome": outcome}
    except Exception as error:
        with cs.connect() as conn:
            conn.execute("UPDATE consumer_reviews SET state='expired' WHERE id=? AND state IN ('issued','reserved')", (token,))
            conn.execute("UPDATE consumer_submission_attempts SET outcome='unknown' WHERE application_id=? AND outcome='attempting'", (app_id,))
            conn.commit()
        try:
            cs.event(app_id, "submission_unknown" if clicked or cs.attempt(app_id) else "reviewing",
                     "提交结果需要核实，不会自动重试" if clicked or cs.attempt(app_id) else "未提交：" + str(error), run_id=run_id)
        except ConsumerError:
            pass
        raise
