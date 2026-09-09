"""恢复审核任务后的显式提交 CLI（R6）。

与 ``apply_one`` 的区别：这里不重新打开申请表、不重新上传/填写，只把
已经填好并保留在常驻 Chrome 里的原标签页接到提交一步。用途：

  python -m apply_bot.review_submit --application <看板里的申请ID>            # 交互式提交
  python -m apply_bot.review_submit --application <ID> --check               # 只读检查页面状态
  python -m apply_bot.review_submit --application <ID> --mark-submitted "回执说明"
                                                                             # 人工标记（user_reported）

安全约束：
- 只连接本项目的常驻会话（browser_session 归属校验）。
- 重连不刷新页面、不重填字段、不覆盖人工修改。
- 页面公司/岗位与记录不一致 → 停止自动操作。
- 最终提交仍走 confirm.py 关卡：本次确认只对这一次提交有效。
- 无明确回执 → submission_unknown（阻止盲目重试），绝不虚报已投递。
"""
from __future__ import annotations

import argparse
import sys
from typing import Any

from . import browser_session, config, state
from .application_store import get_application, update_application
from .browser import BrowserError, record_browser_event
from .confirm import ConfirmContext, confirm
from .portals import adapter_for_url
from .portals.base import Blocked, JobInfo


def _connect_page(session: dict[str, Any], tab: dict[str, Any]):
    from playwright.sync_api import sync_playwright

    p = sync_playwright().start()
    try:
        browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{session['port']}", timeout=15_000)
        candidates = []
        for context in browser.contexts:
            for page in context.pages:
                candidates.append(page)
        # 用 URL 去掉查询/fragment 后匹配原标签页；多页同 URL 时拒绝歧义。
        stripped = browser_session._strip_url(tab.get("url") or "")
        if stripped:
            matches = [page for page in candidates
                       if browser_session._strip_url(page.url) == stripped]
        else:
            matches = candidates
        if len(matches) != 1:
            p.stop()
            raise BrowserError(
                f"无法唯一定位原审核标签页（匹配 {len(matches)} 个）；请关闭多余同名标签页后重试。"
                "不会自动刷新或猜测页面。")
        return p, browser, matches[0]
    except Exception:
        p.stop()
        raise


def _page_snapshot(page: Any) -> dict[str, str]:
    try:
        body = page.locator("body").inner_text(timeout=3000)
    except Exception:
        body = ""
    return {"url": page.url, "title": page.title(), "text_head": body[:800]}


def run(application_id: str, *, check_only: bool = False,
        mark_submitted: str = "") -> int:
    app = get_application(application_id)
    if app is None:
        print(f"未找到申请记录: {application_id}")
        return 2
    from . import consumer_store
    if consumer_store.preparation(application_id) and not check_only:
        print("这份申请绑定了网页审核，请在申请详情中检查并确认，或记录人工核实结果。")
        return 2
    if not check_only and not mark_submitted and (app.get("status") in consumer_store.TERMINAL or consumer_store.attempt(application_id)):
        print("该申请已提交或结果待核实，禁止重复提交。")
        return 2
    url = app.get("url") or ""
    if not url:
        print("该记录没有岗位 URL，无法执行恢复提交")
        return 2
    if mark_submitted:
        updated = update_application(application_id, {"status": "applied"})
        state.record(app.get("portal") or "", app["company"], app["title"], url, "submitted",
                     resume=app.get("resume") or None, receipt=f"user_reported: {mark_submitted}")
        print(f"已按人工报告标记为已投递（来源 user_reported）：{mark_submitted}")
        _ = updated
        return 0

    tab = browser_session.find_tab(application_id=application_id)
    if tab is None:
        print("没有找到该申请对应的审核标签页映射；请先通过看板/apply --review 完成填写并保留页面。")
        return 2
    session = next((s for s in browser_session._load_registry()
                    if s.get("session_id") == tab.get("session_id")), None)
    if session is None or not browser_session.verify_session(session):
        print("原审核浏览器已停止（用户关闭或进程退出）；原表单可能已丢失，无法恢复提交。")
        return 3
    status = browser_session.check_tab(tab["target_id"], tab["session_id"])
    if status["state"] != "open":
        print(f"原标签页已{('关闭' if status['state'] == 'closed' else '不可达')}；"
              "重开只是重新打开岗位，表单不会恢复，因此不执行提交。")
        return 3

    adapter = adapter_for_url(url)
    if adapter is None:
        print(f"该 URL 没有已适配的站点适配器: {url}")
        return 2

    p = None
    try:
        p, _browser, page = _connect_page(session, tab)
        snapshot = _page_snapshot(page)
        print(f"[页面] {snapshot['title']}\n       {snapshot['url']}")
        # 岗位身份校验：页面内容必须仍包含公司或岗位名（DOM 身份与记录一致才继续）。
        company = app.get("company") or ""
        title = app.get("title") or ""
        if company and company not in snapshot["text_head"] and title and title not in snapshot["text_head"]:
            print("⛔ 页面内容与记录的公司/岗位不一致——已停止自动操作。请在浏览器中人工核对。")
            return 4
        if check_only:
            print("只读检查结果（未做任何操作）：")
            print(f"  记录状态: {app.get('status')}")
            print(f"  绑定简历: {app.get('resume') or '（无）'}")
            print(f"  已有回执: {app.get('receipt') or '（无）'}")
            print(f"  页面标题: {snapshot['title']}")
            print(f"  页面正文前 200 字: {snapshot['text_head'][:200]}")
            return 0

        job = JobInfo(title=title or snapshot["title"] or "", company=company, url=url)
        fields = ["页面已由此前流程填写；本次只执行最终提交"]
        ctx = ConfirmContext(
            portal=adapter.name, job_title=job.title, company=job.company, url=url,
            resume=app.get("resume") or None, fields=fields,
            notes=["本次确认仅对这一次点击提交有效；提交后保留页面供核对回执。"],
        )
        if not confirm(ctx):
            print("已取消；页面保持原样，未做任何操作。")
            return 4
        adapter.submit(page, job)
        receipt = adapter.wait_receipt(page, job)
        if receipt:
            state.record(adapter.name, job.company, job.title, url, "submitted",
                         resume=app.get("resume") or None, receipt=receipt,
                         steps=["恢复审核任务后提交（review_submit）"])
            print(f"✔ 已提交（回执: {receipt}）；页面保留供人工核对。")
        else:
            state.record(adapter.name, job.company, job.title, url, "submission_unknown",
                         resume=app.get("resume") or None,
                         error="review_submit 提交动作已执行但未检测到明确回执",
                         steps=["恢复审核任务后提交（无明确回执）"])
            print("⚠ 提交动作已执行但未检测到明确回执；已记录 submission_unknown 并阻止自动重试。")
        record_browser_event("review_submit_done", portal=adapter.name, url=url,
                             receipt=bool(receipt))
        return 0
    except Blocked as e:
        print(f"⛔ 站点阻止：{e}")
        return 5
    except BrowserError as e:
        print(f"⛔ 浏览器错误：{e}")
        return 6
    finally:
        if p is not None:
            try:
                p.stop()  # 只断开 Playwright；常驻 Chrome 继续运行
            except Exception:
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="恢复审核任务后的显式提交（需要逐次确认）")
    parser.add_argument("--application", required=True, help="看板申请记录 ID")
    parser.add_argument("--check", action="store_true", help="只读检查页面状态，不做任何操作")
    parser.add_argument("--mark-submitted", metavar="说明",
                        help="人工标记已投递（来源 user_reported；不连接浏览器）")
    args = parser.parse_args(argv)
    return run(args.application, check_only=args.check, mark_submitted=args.mark_submitted or "")


if __name__ == "__main__":
    sys.exit(main())
