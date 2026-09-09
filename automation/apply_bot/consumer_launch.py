"""One-click Windows startup. Fixed local services, visible diagnostics, no portal actions."""
from __future__ import annotations
import argparse
import html
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

from . import config, consumer


def health(url):
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            return response.status, response.read()
    except Exception:
        return None


def diagnose():
    checks = consumer.system_status()["checks"]
    checks += [{"name": "Node.js", "ok": bool(shutil.which("node"))},
               {"name": "网页依赖", "ok": (config.AUTOMATION_DIR/"dashboard/node_modules/next/dist/bin/next").is_file()}]
    return {"ready": all(c["ok"] for c in checks), "checks": checks}


def failure(message, *, open_browser=True):
    config.STATE_DIR.mkdir(parents=True, exist_ok=True)
    target = config.STATE_DIR/"startup-help.html"
    rows = "".join(f"<li>{html.escape(c['name'])}：{'可用' if c['ok'] else '需要安装'}</li>" for c in diagnose()["checks"])
    target.write_text("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>求职助手启动自检</title><style>body{font:17px/1.8 system-ui;max-width:760px;margin:70px auto;padding:24px;background:#f5f5f7;color:#222}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:20px;border-radius:12px}</style><h1>启动还差一步</h1><p>" + html.escape(message) + "</p><ul>" + rows + "</ul><p>修复后重新双击“启动求职助手”。你的求职资料已保留。</p><details><summary>给协助安装的人看的步骤</summary><p>需要 Python、Node.js、Chrome 和含 LuaLaTeX 的 MiKTeX。安装时允许系统字体；MiKTeX 包缺失请在控制台补齐。</p><pre>在仓库目录运行：\npython -m pip install -r automation/apply_bot/requirements.txt\ncd automation/dashboard\nnpm ci</pre></details></html>", encoding="utf-8")
    print(message, flush=True)
    if open_browser: webbrowser.open(target.as_uri())
    return 2


def run(*, open_browser=True):
    status = diagnose()
    if not status["ready"]:
        return failure("缺少运行组件，请根据下面的自检结果补齐。", open_browser=open_browser)
    front = config.AUTOMATION_DIR/"dashboard"
    runtime = config.STATE_DIR/"consumer-runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        processes = json.loads((runtime/"processes.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        processes = []
    try:
        existing = health("http://127.0.0.1:8765/api/health")
        if existing:
            payload = json.loads(existing[1])
            if payload.get("consumer_version") != 2 or payload.get("public_mode"):
                return failure("8765 端口运行着其他版本或公开模式服务。请先关闭原服务，再重新启动。", open_browser=open_browser)
        else:
            log = (runtime/"api.log").open("a", encoding="utf-8")
            try:
                proc = subprocess.Popen([sys.executable, "-m", "apply_bot.dashboard", "--api-only"], cwd=config.AUTOMATION_DIR,
                                        stdout=log, stderr=subprocess.STDOUT, creationflags=flags)
            finally: log.close()
            processes = [p for p in processes if p.get("role") != "api"] + [{"role": "api", "pid": proc.pid}]
        current_front = health("http://127.0.0.1:4173/today")
        if not current_front:
            source_files = [p for folder in [front/"app", front/"public"] if folder.exists() for p in folder.rglob("*") if p.is_file()]
            source_files += [front/"package-lock.json", front/"next.config.ts"]
            built = front/".next/BUILD_ID"
            if not built.is_file() or any(p.is_file() and p.stat().st_mtime > built.stat().st_mtime for p in source_files):
                print("正在准备网页，首次启动可能需要几分钟…", flush=True)
                with (runtime/"build.log").open("w", encoding="utf-8") as log:
                    result = subprocess.run([shutil.which("node"), str(front/"node_modules/next/dist/bin/next"), "build"], cwd=front, stdout=log, stderr=subprocess.STDOUT, creationflags=flags, timeout=600)
                if result.returncode:
                    return failure("网页构建失败。详细原因保存在本机启动日志 build.log 中。", open_browser=open_browser)
            log = (runtime/"frontend.log").open("a", encoding="utf-8")
            try:
                proc = subprocess.Popen([shutil.which("node"), str(front/"node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", "4173"], cwd=front, stdout=log, stderr=subprocess.STDOUT, creationflags=flags)
            finally: log.close()
            processes = [p for p in processes if p.get("role") != "frontend"] + [{"role": "frontend", "pid": proc.pid}]
        (runtime/"processes.json").write_text(json.dumps(processes), encoding="utf-8")
        for _ in range(60):
            if health("http://127.0.0.1:8765/api/health") and health("http://127.0.0.1:4173/today"):
                url = "http://127.0.0.1:4173/today?mode=real"
                print("求职助手已启动：" + url, flush=True)
                if open_browser: webbrowser.open(url)
                return 0
            time.sleep(1)
        return failure("服务未能及时启动，请查看本机启动日志后重试。", open_browser=open_browser)
    except Exception as error:
        return failure("启动未完成：" + str(error), open_browser=open_browser)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if args.check:
        result = diagnose(); print(json.dumps(result, ensure_ascii=False)); sys.exit(0 if result["ready"] else 2)
    sys.exit(run(open_browser=not args.no_browser))
