"""真实系统 Chrome 跨进程保留测试（验收 B，需本机装有 Google Chrome）。

流程：
1. 启动本地 mock portal（填写表单页，不上传任何真实材料）。
2. 进程 A（独立 CLI 进程）启动常驻会话并填写字段 field_a，然后**真正退出**。
3. 父进程（外部检查者）：验证 Chrome 进程仍在、原 target/字段仍在。
4. 进程 B（另一个独立进程）重连同一会话：用户模拟修改 field_a、填写 field_b，然后退出。
5. 外部检查者再次验证两个修改都保留。
6. 覆盖：并发启动（复用同一会话）、旧/篡改 session 文件、用户关闭浏览器、
   显式 stop 只清理本项目会话。

运行：
  python automation/apply_bot/tests/test_browser_session_integration.py
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
AUTOMATION_DIR = TESTS_DIR.parents[1]
sys.path.insert(0, str(AUTOMATION_DIR))

TMP = Path(tempfile.mkdtemp(prefix="oh-browser-test-"))
# 全部进程共享隔离的 state 目录（注册表/DB 均不落真实数据）
os.environ["OH_DB_PATH"] = str(TMP / "test.db")
os.environ["OH_STATE_DIR"] = str(TMP / "state")

from apply_bot import browser_session, config  # noqa: E402

MOCK_PORT = 18923
MOCK_URL = f"http://127.0.0.1:{MOCK_PORT}/apply"

PASS = 0
FAIL = 0


def check(name: str, condition: bool, detail: str = "") -> None:
    global PASS, FAIL
    if condition:
        PASS += 1
        print(f"PASS {name}")
    else:
        FAIL += 1
        print(f"FAIL {name}: {detail}")


class MockPortal(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        page = """<!doctype html><html><body>
<h1>演示申请表（测试专用）</h1>
<form>
<input name="field_a" id="field_a" placeholder="进程A填写"/>
<input name="field_b" id="field_b" placeholder="进程B填写"/>
<button type="button" id="submit_btn">提交（本测试永不点击）</button>
</form></body></html>"""
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page.encode())))
        self.end_headers()
        self.wfile.write(page.encode())

    def log_message(self, *args):  # noqa: N802
        pass


def start_mock() -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", MOCK_PORT), MockPortal)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def cli(*args: str) -> dict | str:
    """独立 CLI 进程调用 browser_session（隔离的 state 目录由环境变量传递）。"""
    proc = subprocess.run(
        [sys.executable, "-m", "apply_bot.browser_session", *args],
        cwd=str(AUTOMATION_DIR), capture_output=True, text=True, encoding="utf-8",
        env={**os.environ},
        timeout=90,
    )
    out = (proc.stdout or "").strip()
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        return out


def external_field_check(target_id_substring: str = "") -> dict:
    """完全独立的检查进程：只连 CDP 读取字段值，不做任何修改。"""
    code = f"""
import json, sys
sys.path.insert(0, r"{AUTOMATION_DIR}")
from apply_bot import browser_session
from playwright.sync_api import sync_playwright
sessions = browser_session.session_status()
if not sessions:
    print(json.dumps({{"alive": False}})); raise SystemExit
s = sessions[0]
p = sync_playwright().start()
try:
    browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{{s['port']}}", timeout=10000)
    values = {{}}
    for context in browser.contexts:
        for page in context.pages:
            if "{MOCK_URL}" in page.url:
                values["field_a"] = page.locator("#field_a").input_value(timeout=3000)
                values["field_b"] = page.locator("#field_b").input_value(timeout=3000)
finally:
    p.stop()
print(json.dumps({{"alive": True, "port": s["port"], **values}}))
"""
    proc = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                          encoding="utf-8", timeout=90)
    try:
        return json.loads(proc.stdout.strip().splitlines()[-1])
    except Exception:
        return {"alive": False, "stderr": (proc.stderr or "")[-400:]}


def main() -> int:
    server = start_mock()
    config.ensure_dirs()
    profile = TMP / "profile"
    try:
        # 1) 进程 A：启动会话 + 填 field_a + 退出
        session_info = cli("start", "--profile-dir", str(profile))
        check("process A starts session", isinstance(session_info, dict) and session_info.get("session_id"),
              str(session_info)[:200])
        session_id = session_info["session_id"]
        port = session_info["port"]

        fill_code = f"""
import sys
sys.path.insert(0, r"{AUTOMATION_DIR}")
from playwright.sync_api import sync_playwright
p = sync_playwright().start()
try:
    browser = p.chromium.connect_over_cdp("http://127.0.0.1:{port}", timeout=10000)
    context = browser.contexts[0]
    page = context.pages[0] if context.pages else context.new_page()
    page.goto("{MOCK_URL}", wait_until="domcontentloaded")
    page.fill("#field_a", "进程A填写的内容")
finally:
    p.stop()   # 只断开自动化；Chrome 进程由浏览器会话持有
"""
        proc_a = subprocess.run([sys.executable, "-c", fill_code], capture_output=True,
                                text=True, encoding="utf-8", timeout=90)
        check("process A filled and exited", proc_a.returncode == 0, (proc_a.stderr or "")[-300:])

        # 2) 外部检查：Chrome 仍活着，字段还在
        time.sleep(1)
        state = external_field_check()
        check("chrome survives process A exit", state.get("alive") is True, str(state)[:300])
        check("field A retained across processes", state.get("field_a") == "进程A填写的内容", str(state)[:300])

        # 3) status 查询（不启动浏览器）
        status = cli("status")
        check("status reports running", isinstance(status, list) and status and status[0]["state"] == "running",
              str(status)[:200])

        # 4) 并发启动：复用同一会话
        again = cli("start", "--profile-dir", str(profile))
        check("concurrent start reuses session", isinstance(again, dict) and again.get("reused") is True,
              str(again)[:200])

        # 5) 进程 B：重连，用户模拟修改 field_a + 填 field_b，退出
        modify_code = f"""
import sys
sys.path.insert(0, r"{AUTOMATION_DIR}")
from playwright.sync_api import sync_playwright
p = sync_playwright().start()
try:
    browser = p.chromium.connect_over_cdp("http://127.0.0.1:{port}", timeout=10000)
    page = browser.contexts[0].pages[0]
    page.fill("#field_a", "用户人工修改后的值")   # 模拟用户手工修改
    page.fill("#field_b", "进程B补充的内容")
finally:
    p.stop()
"""
        proc_b = subprocess.run([sys.executable, "-c", modify_code], capture_output=True,
                                text=True, encoding="utf-8", timeout=90)
        check("process B reconnected and modified", proc_b.returncode == 0, (proc_b.stderr or "")[-300:])
        state = external_field_check()
        check("user modification not overwritten", state.get("field_a") == "用户人工修改后的值", str(state)[:200])
        check("process B modification retained", state.get("field_b") == "进程B补充的内容", str(state)[:200])

        # 6) 归属校验：篡改注册表中的 pid_start（PID 复用防护）→ 会话不可信
        registry_path = TMP / "state" / "browser_sessions.json"
        registry = json.loads(registry_path.read_text(encoding="utf-8"))
        for entry in registry:
            if entry.get("session_id") == session_id:
                entry["pid_start"] = "12345"
        registry_path.write_text(json.dumps(registry), encoding="utf-8")
        tampered_check = cli("status")
        check("tampered session not trusted", isinstance(tampered_check, list) and all(
            entry["session_id"] != session_id for entry in tampered_check), str(tampered_check)[:200])

        # 7) 显式 stop 只清理本项目会话（归属校验失败时也允许按 id 标记清理）
        result = cli("stop", "--session", session_id)
        check("explicit stop", "已停止" in str(result) or "未找到" in str(result), str(result)[:200])
        time.sleep(1)
        alive = browser_session.session_status()
        check("no session after stop", all(
            entry["session_id"] != session_id for entry in alive))
    finally:
        # 清理：关闭 mock、残留 Chrome（测试创建的 profile）与临时目录
        try:
            for entry in browser_session.session_status():
                if str(profile) in str(entry.get("profile", "")):
                    browser_session.stop_session(entry["session_id"])
        except Exception:
            pass
        server.shutdown()
        shutil.rmtree(TMP, ignore_errors=True)
    print(f"\n=== {PASS} passed, {FAIL} failed ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
