"""Real frontend + real isolated API + local test portal; all external traffic denied."""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser()
parser.add_argument("--base-url", default="http://127.0.0.1:4173")
parser.add_argument("--out", type=Path, default=ROOT/".evidence/d2-20260909")
args = parser.parse_args()
out = args.out.resolve(); out.mkdir(parents=True, exist_ok=True)
fixture_root = out/("web-run-" + str(time.time_ns())); fixture_root.mkdir()
port = 18766
api = f"http://127.0.0.1:{port}"
results = {}
errors = []
denied = []

def read(path):
    with urllib.request.urlopen(api+path, timeout=8) as response: return json.loads(response.read())

def record(name, value):
    results[name] = value
    (out/"consumer-browser-results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({name: value}, ensure_ascii=True), flush=True)

log = (out/"consumer-browser-server.log").open("w", encoding="utf-8")
process = subprocess.Popen([sys.executable, str(ROOT/"automation/apply_bot/tests/consumer_fixture_server.py"), "--root", str(fixture_root), "--port", str(port)], cwd=ROOT, stdout=log, stderr=log,
    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
try:
    for _ in range(50):
        if process.poll() is not None: raise RuntimeError("Fixture API failed; see consumer-browser-server.log")
        try:
            if read("/api/health")["ok"]: break
        except Exception: time.sleep(.2)
    jobs = json.loads((fixture_root/"fixture.json").read_text())
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, reduced_motion="reduce")
        def proxy(route):
            request = route.request
            parsed = urlparse(request.url)
            if parsed.path.startswith("/api/"):
                response = route.fetch(url=api + parsed.path + ("?" + parsed.query if parsed.query else ""), headers={**request.headers, "host": f"127.0.0.1:{port}", "origin": args.base_url})
                route.fulfill(response=response)
            elif request.url.startswith(args.base_url+"/"): route.continue_()
            else: denied.append(request.url); route.abort()
        ctx.route("**/*", proxy)
        page = ctx.new_page(); page.set_default_timeout(15000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        def go(path):
            page.goto(args.base_url + path, wait_until="domcontentloaded")
            page.wait_for_function("!!document.querySelector('.app-frame')")
        def shot(name): page.screenshot(path=str(out/name), full_page=True, animations="disabled")
        def loaded(text, timeout=15000): expect(page.get_by_text(text, exact=True).first).to_be_visible(timeout=timeout)

        go("/me/preferences?mode=real")
        expect(page.get_by_label("姓名", exact=True)).to_have_value("")
        page.get_by_label("选择简历文件").set_input_files(str(out/"fixture-resume.pdf"))
        expect(page.get_by_label("姓名", exact=True)).to_have_value("林测试")
        assert read("/api/consumer/profile")["exists"] is False
        page.get_by_label("每周可到岗天数（1–7）", exact=True).fill("3")
        page.get_by_label("可实习月数（1–36）", exact=True).fill("4")
        page.get_by_label("最早到岗日期（如 2026-10-01 或立即）", exact=True).fill("2026-10-01")
        page.get_by_role("checkbox", name="我已核对以上资料", exact=False).check()
        page.get_by_role("button", name="确认并保存资料", exact=True).click()
        loaded("资料已保存，之后生成的简历会使用这份资料。")
        assert read("/api/consumer/profile")["profile"]["identity"]["name"] == "林测试"
        record("pdf_import_draft_then_explicit_profile_save", "passed")

        go("/jobs/" + jobs["job_id"])
        loaded("数据分析实习生")
        page.get_by_role("button", name="收藏", exact=True).click()
        go("/jobs?fav=1")
        expect(page.get_by_role("button", name="查看 隔离测试公司 数据分析实习生", exact=True)).to_have_count(1)
        record("real_favorite_filter", "passed")
        go("/jobs/" + jobs["manual_job_id"] + "/prepare")
        loaded("条件不一致")
        assert page.get_by_role("radio").count() == 1
        page.get_by_role("checkbox", name="我已核对这份岗位", exact=False).check()
        page.get_by_role("button", name="开始生成简历", exact=True).click()
        page.wait_for_url("**/applications/**")
        loaded("简历已准备，去官网申请", timeout=90000)
        assert read("/fixture-stats")["uploads"] == []
        record("manual_portal_materials_without_upload", "passed")

        go("/jobs/" + jobs["job_id"] + "/prepare")
        page.get_by_role("radio", name="准备简历并填写申请", exact=False).check()
        page.get_by_role("checkbox", name="我已核对这份岗位", exact=False).check()
        page.get_by_role("button", name="开始准备并填写", exact=True).click()
        page.wait_for_url("**/applications/**")
        application_id = page.url.rsplit("/",1)[1]
        loaded("等你检查申请", timeout=90000)
        view = read("/api/consumer/applications/"+application_id)
        stats = read("/fixture-stats")
        assert len(stats["uploads"]) == 1 and stats["submits"] == 0
        assert stats["uploads"][0]["sha256"] == view["material"]["sha256"]
        assert stats["uploads"][0]["filename"] == view["material"]["filename"]
        page.reload(wait_until="domcontentloaded"); loaded("等你检查申请")
        assert len(read("/fixture-stats")["uploads"]) == 1
        record("generated_pdf_exact_filename_hash_upload_and_refresh", "passed")
        page.get_by_role("button", name="检查当前表单", exact=True).click()
        loaded("检查完成，等你确认")
        page.get_by_text("查看当前申请页面截图", exact=True).click()
        shot("application-review-light-1440.png")
        page.set_viewport_size({"width":390,"height":844})
        shot("application-review-light-390.png")
        page.get_by_role("button", name="检查并提交", exact=True).click()
        expect(page.get_by_role("dialog")).to_be_visible()
        assert page.get_by_role("dialog").evaluate("e=>e.getBoundingClientRect().right<=innerWidth")
        shot("application-confirm-light-390.png")
        page.get_by_role("checkbox", name="我已逐项检查简历和当前申请页面", exact=False).check()
        page.get_by_role("button", name="确认提交一次", exact=True).click()
        loaded("已投递")
        page.reload(wait_until="domcontentloaded"); loaded("已投递")
        assert read("/fixture-stats")["submits"] == 1
        assert page.get_by_role("button", name="检查并提交", exact=True).count() == 0
        record("review_human_confirmation_receipt_and_no_resubmit", "passed")

        layout = []
        for theme in ["light", "dark"]:
            page.evaluate("t => localStorage.setItem('oh-theme',t)", theme)
            for width in [320,390,768,1440]:
                page.set_viewport_size({"width": width, "height": 900})
                for label,path in [("today","/today"),("jobs","/jobs"),("profile","/me/preferences"),("prepare","/jobs/"+jobs["manual_job_id"]+"/prepare"),("application","/applications/"+application_id),("dashboard","/dashboard")]:
                    go(path); page.wait_for_timeout(300)
                    size = page.evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth})")
                    assert size["scroll"] <= size["width"], (theme,width,label,size)
                    layout.append({"theme":theme,"page":label,**size})
                    if width in [390,1440] and label in ["jobs","prepare","application","dashboard"]: shot(f"real-{label}-{theme}-{width}.png")
        record("responsive_layout", layout)
        record("page_errors", errors); record("external_requests_denied", denied)
        assert not errors and not denied
        browser.close()
finally:
    # Only the fixture server and Chrome processes descended from this test process.
    try:
        import psutil
        parent = psutil.Process(process.pid)
        for child in parent.children(recursive=True):
            try: child.terminate()
            except psutil.NoSuchProcess: pass
        parent.terminate()
    except (ImportError, ProcessLookupError): process.terminate()
    process.wait(timeout=15)
    log.close()
