"""Test-only API with an isolated local portal. Never imported by production code."""
from __future__ import annotations
import argparse
import json
import sys
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from apply_bot import consumer_browser, consumer_store, dashboard, job_tasks, tasks
from apply_bot.portals.base import JobInfo
from test_consumer import isolated, seed_job

parser = argparse.ArgumentParser()
parser.add_argument("--root", type=Path, required=True)
parser.add_argument("--port", type=int, default=18765)
args = parser.parse_args()
root = args.root.resolve()
root.mkdir(parents=True, exist_ok=True)
holder = {}
stats = {"uploads": [], "submits": 0}
origin = f"http://127.0.0.1:{args.port}"
html = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>本地隔离招聘表单</title>
<style>body{font:18px sans-serif;max-width:720px;margin:40px auto;padding:20px}label{display:block;margin:20px 0}input,button{padding:12px;font:inherit}button{background:#1764c0;color:white;border:0;border-radius:8px}</style>
<h1>隔离测试公司 · 数据分析实习生</h1><p>仅本机测试，不连接招聘网站。</p>
<form id="application"><label>姓名 <input name="name" required></label><label>邮箱 <input name="email" type="email" required></label><label>电话 <input name="phone" required></label><label>简历 <input name="resume" type="file" required></label><button>提交申请</button></form><p id="receipt"></p>
<script>document.querySelector('form').onsubmit=async e=>{e.preventDefault();let r=await fetch('/fixture-submit',{method:'POST'});document.querySelector('#receipt').textContent=(await r.json()).receipt;};</script></html>'''

class Handler(dashboard.DashboardHandler):
    def do_GET(self):
        if self.path.startswith("/fixture?") or self.path == "/fixture":
            data = html.encode(); self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.end_headers(); self.wfile.write(data)
        elif self.path == "/fixture-stats": self._send(200, stats)
        else: super().do_GET()
    def do_POST(self):
        if self.path == "/fixture-submit":
            stats["submits"] += 1
            self._send(200, {"receipt": "LOCAL-RECEIPT-001 已收到测试申请"})
        else: super().do_POST()

class Adapter:
    name = "tencent"
    home_url = origin + "/fixture"
    login_url = None
    def is_logged_in(self, _page): return True
    def open_job(self, page, url):
        page.goto(origin + "/fixture")
        return JobInfo("数据分析实习生", "隔离测试公司", url)
    def open_apply_form(self, page, job): pass
    def fill_form(self, page, job, profile, resume):
        for key in ["name", "email", "phone"]: page.locator(f"[name={key}]").fill(profile["identity"][key])
        page.locator("[name=resume]").set_input_files(str(resume))
        stats["uploads"].append({"filename": resume.name, "sha256": consumer_store.file_hash(resume)})
        return ["姓名", "邮箱", "电话", "简历"]
    def verify(self, page, job):
        return [] if page.locator("form").evaluate("f => f.checkValidity()") else ["表单还有必填项"]
    def submit(self, page, job): page.get_by_role("button", name="提交申请").click()
    def wait_receipt(self, page, job):
        page.locator("#receipt").filter(has_text="LOCAL-RECEIPT").wait_for()
        return page.locator("#receipt").inner_text()

def launch(**_kwargs):
    from playwright.sync_api import sync_playwright
    if not holder:
        p = sync_playwright().start()
        browser = p.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 1100, "height": 850})
        context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
        holder.update(p=p, browser=browser, context=context)
    page = holder["context"].new_page()
    holder["page"] = page
    class Retained:
        def stop(self): pass
    return Retained(), holder["context"], page

@contextmanager
def retained(_app):
    yield holder["page"], {"target_id": "test-local-target", "session_id": "test-local-session"}

with isolated(root), patch.object(job_tasks, "launch", launch), patch.object(job_tasks, "adapter_for_url", return_value=Adapter()), patch.object(consumer_browser, "adapter_for_name", return_value=Adapter()), patch.object(consumer_browser, "retained_page", retained):
    job = seed_job()
    manual = seed_job("manual", manual=True)
    (root/"fixture.json").write_text(json.dumps({"job_id": job["job_id"], "manual_job_id": manual["job_id"]}), encoding="utf-8")
    consumer_store.recover()
    tasks.start_worker()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("FIXTURE_READY", flush=True)
    server.serve_forever()
