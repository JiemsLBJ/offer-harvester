"""本机求职控制台 + 岗位发现站：统一 API 服务。

两个网站共用本 API 与 automation/dashboard 前端：
- 岗位发现（公开字段白名单）：/api/jobs、/api/jobs/<id>、/api/jobs/facets
- 私人投递管理：/api/dashboard、/api/applications、/api/queue、/api/tasks、
  /api/browser/*、/api/requirements、/api/sources

安全：
- 只绑定 127.0.0.1；对有副作用的请求校验 Host 与 Origin（不仅靠 CORS 头）。
- 公开接口只输出 job_catalog.PUBLIC_JOB_FIELDS 白名单字段，不含评分、收藏、
  队列、备注、简历、浏览器会话或原始私人错误。
- OH_PUBLIC_MODE=1 时（只读公开模式）私人接口一律 404，私人页面在后端无数据。

用法：
  cd automation
  python -m apply_bot.dashboard            # API + 前端开发服务器
  python -m apply_bot.dashboard --prod     # API + 前端生产构建（先 npm run build）
  python -m apply_bot.dashboard --api-only
  OH_PUBLIC_MODE=1 python -m apply_bot.dashboard --api-only   # 公开只读模式
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse, quote

from . import (application_store, browser_session, config, form_learning,
               job_catalog, source_monitor, tasks as job_tasks, tracker)
from . import consumer, consumer_store
from .consumer_store import ConsumerError


PUBLIC_MODE = os.environ.get("OH_PUBLIC_MODE", "").strip().lower() in {"1", "true", "yes", "on"}

TRACKER_STATUSES = {
    "drafted", "applied", "interview", "offer", "hired", "rejected",
    "no_response", "offer_declined", "withdrawn",
}

# 队列绑定简历只允许 cv/ 与 documents/ 下的真实文件（R7：不接受任意路径）。
_ALLOWED_RESUME_ROOTS = (config.CV_DIR, config.DOCUMENTS_DIR)
_RESUME_SUFFIXES = {".pdf", ".doc", ".docx"}

QUEUE_STATUSES = {
    "", "queued", "waiting_eval", "waiting_materials", "ready",
    "filling", "reviewing", "submission_unknown", "submitted", "blocked",
}


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _sync_tracker(app: dict[str, Any]) -> None:
    status = app["status"] if app["status"] in TRACKER_STATUSES else "drafted"
    tracker.upsert(
        app["company"], app["title"], portal=app["portal"], url=app["url"],
        cv_file=app.get("resume", ""), fit_rating=app.get("fit_rating", ""),
        status=status, deadline=app.get("deadline", ""), sector=app.get("sector", ""),
        role_type=app.get("role_type", ""),
    )


def _dashboard_payload() -> dict[str, Any]:
    payload = application_store.dashboard_payload()
    payload.update(source_monitor.source_payload())
    return payload


def _public_job_payload(job_id: str) -> dict[str, Any]:
    job = job_catalog.get_job(job_id, include_private=False)
    if job is None:
        raise ApiError(404, "岗位不存在")
    return job


def _validate_resume_path(raw: str) -> str:
    if not raw:
        return ""
    path = Path(raw)
    if not path.is_absolute():
        path = (config.WORKSPACE / raw).resolve()
    resolved = path.resolve()
    if not any(resolved.is_relative_to(root.resolve()) for root in _ALLOWED_RESUME_ROOTS if root.exists()):
        raise ApiError(400, "简历路径必须位于仓库 cv/ 或 documents/ 目录内")
    if resolved.suffix.lower() not in _RESUME_SUFFIXES:
        raise ApiError(400, "简历只支持 PDF/DOC/DOCX")
    if not resolved.exists():
        raise ApiError(400, f"简历文件不存在: {resolved.name}")
    return str(resolved)


def _queue_payload() -> dict[str, Any]:
    items = job_catalog.list_jobs(include_private=True, per_page=100)
    queued = [item for item in items["items"]
              if (item.get("decision") or {}).get("queue_status")]
    return {"items": queued, "count": len(queued)}


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "JobDashboard/2.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        if os.environ.get("OH_QUIET_LOG") != "1":
            print(f"[dashboard] {self.address_string()} {fmt % args}")

    # ----- 通用安全设施 -----

    def _same_origin(self) -> bool:
        """对有副作用的请求做 Host/Origin 校验（不只设置 CORS 响应头）。

        允许的 Origin/Host 只限回环上的 API 端口与前端端口；其它来源
        （包括本机其他端口上的页面）一律拒绝，防跨站与 DNS rebinding。
        """
        api_port = self.server.server_address[1]
        host = (self.headers.get("Host") or "").lower()
        allowed_hosts = {
            f"127.0.0.1:{api_port}", f"localhost:{api_port}",
        }
        if host not in allowed_hosts:
            return False
        origin = self.headers.get("Origin") or ""
        if not origin:
            return True  # 同源 fetch 不一定带 Origin；Host 已校验
        allowed_origins = set()
        for port in {api_port, 4173}:
            allowed_origins |= {
                f"http://127.0.0.1:{port}", f"http://localhost:{port}",
            }
        return origin.lower().rstrip("/") in allowed_origins

    def _origin(self) -> str | None:
        origin = self.headers.get("Origin", "")
        if self._same_origin() and origin:
            return origin
        return None

    def _send(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        origin = self._origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        limit = 12_000_000 if urlparse(self.path).path == "/api/consumer/imports" else 1_000_000
        if length < 0 or length > limit:
            raise ApiError(413, "请求体过大")
        raw = self.rfile.read(length) if length else b"{}"
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ApiError(400, "请求体必须是 JSON 对象")
        return payload

    def _file(self, path: str) -> None:
        target, mime, name = consumer.file_resource(path)
        if not target.is_file():
            raise ConsumerError("文件不存在", 404)
        raw = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Disposition", "inline; filename*=UTF-8''" + quote(name))
        origin = self._origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        origin = self._origin()
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Vary", "Origin")
        self.end_headers()

    # ----- 路由 -----

    def do_GET(self) -> None:  # noqa: N802
        try:
            parsed = urlparse(self.path)
            path, query = parsed.path, parse_qs(parsed.query)
            if path == "/api/health":
                self._send(200, {"ok": True, "local_only": True, "public_mode": PUBLIC_MODE, "consumer_version": 2})
                return
            if path == "/api/jobs" or path == "/api/jobs/facets":
                if path == "/api/jobs/facets":
                    payload = job_catalog.list_jobs(per_page=1)
                    self._send(200, {"facets": payload["facets"]})
                    return
                items = job_catalog.list_jobs(
                    query=(query.get("q") or [""])[0],
                    location=(query.get("location") or [""])[0],
                    category=(query.get("category") or [""])[0],
                    provider=(query.get("provider") or [""])[0],
                    work_mode=(query.get("work_mode") or [""])[0],
                    state=(query.get("state") or [""])[0],
                    sort=(query.get("sort") or ["recent"])[0],
                    page=int((query.get("page") or ["1"])[0] or 1),
                    per_page=int((query.get("per_page") or ["30"])[0] or 30),
                    include_private=False,
                )
                self._send(200, items)
                return
            if path.startswith("/api/jobs/"):
                job_id = path.removeprefix("/api/jobs/")
                if "/" in job_id or not re.fullmatch(r"[0-9a-f]{16,24}", job_id):
                    raise ApiError(404, "岗位不存在")
                self._send(200, _public_job_payload(job_id))
                return
            if PUBLIC_MODE:
                # 公开模式：私人接口一律不存在（隐藏导航不是隔离措施）。
                raise ApiError(404, "接口不存在")

            if not self._same_origin():
                raise ApiError(403, "跨源请求被拒绝")
            if path.startswith("/api/consumer/"):
                subpath = path.removeprefix("/api/consumer/")
                if subpath.split("/")[-1] in {"file", "preview", "screenshot"}:
                    self._file(subpath)
                else:
                    self._send(200, consumer.get(subpath))
                return

            if path == "/api/dashboard":
                self._send(200, _dashboard_payload())
                return
            if path == "/api/queue":
                self._send(200, _queue_payload())
                return
            if path == "/api/tasks":
                self._send(200, {"tasks": job_tasks.list_tasks()})
                return
            if path.startswith("/api/tasks/"):
                task = job_tasks.get_task(path.removeprefix("/api/tasks/"))
                self._send(200, {"task": task}) if task else self._send(404, {"error": "任务不存在"})
                return
            if path == "/api/browser/sessions":
                self._send(200, {"sessions": browser_session.session_status()})
                return
            if path == "/api/browser/tabs":
                self._send(200, {"tabs": browser_session.list_tabs()})
                return
            if path == "/api/private/jobs":
                items = job_catalog.list_jobs(
                    query=(query.get("q") or [""])[0],
                    location=(query.get("location") or [""])[0],
                    category=(query.get("category") or [""])[0],
                    provider=(query.get("provider") or [""])[0],
                    state=(query.get("state") or [""])[0],
                    sort=(query.get("sort") or ["recent"])[0],
                    page=int((query.get("page") or ["1"])[0] or 1),
                    per_page=int((query.get("per_page") or ["30"])[0] or 30),
                    include_private=True,
                    favorite=int((query.get("favorite") or ["0"])[0] or 0) or None,
                    queue_status=(query.get("queue_status") or [""])[0],
                )
                self._send(200, items)
                return
            if path.startswith("/api/private/jobs/"):
                job_id = path.removeprefix("/api/private/jobs/")
                job = job_catalog.get_job(job_id, include_private=True)
                self._send(200, job) if job else self._send(404, {"error": "岗位不存在"})
                return
            if path == "/api/private/duplicates":
                self._send(200, {"items": job_catalog.list_duplicates()})
                return
            if path.startswith("/api/applications/"):
                app = application_store.get_application(path.removeprefix("/api/applications/"))
                self._send(200, app) if app else self._send(404, {"error": "岗位不存在"})
                return
            raise ApiError(404, "接口不存在")
        except (ApiError, ConsumerError) as e:
            self._send(e.status, {"error": e.args[0]})
        except (ValueError, json.JSONDecodeError) as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": f"本机数据操作失败: {e}"})

    def do_POST(self) -> None:  # noqa: N802
        try:
            if not self._same_origin():
                raise ApiError(403, "跨源请求被拒绝")
            if PUBLIC_MODE:
                raise ApiError(404, "接口不存在")
            path = urlparse(self.path).path
            if path.startswith("/api/consumer/"):
                if self.headers.get_content_type() != "application/json":
                    raise ApiError(415, "请使用 JSON 请求")
                self._send(200, consumer.post(path.removeprefix("/api/consumer/"), self._read_json()))
                return
            if path == "/api/sync":
                # 重新读取本机已有记录（seen/apply_log/tracker → SQLite），不触网。
                imported = application_store.import_existing_sources()
                learned = form_learning.import_historical_snapshots()
                self._send(200, {"ok": True, "imported": imported, "learned": learned,
                                 "data": _dashboard_payload()})
                return
            if path == "/api/tasks":
                payload = self._read_json()
                task = job_tasks.submit_task(str(payload.get("kind") or ""), payload.get("params") or {})
                self._send(200, {"ok": True, "task": task})
                return
            if path == "/api/browser/focus":
                payload = self._read_json()
                application_id = str(payload.get("application_id") or "")
                tab = browser_session.find_tab(application_id=application_id)
                if tab is None:
                    raise ApiError(404, "该申请没有登记的浏览器标签页")
                status = browser_session.check_tab(tab["target_id"], tab["session_id"])
                if status["state"] != "open":
                    raise ApiError(410, f"原标签页已{status['state']}；重开只是重新打开岗位，表单不会恢复")
                ok = browser_session.focus_tab(tab["session_id"], tab["target_id"])
                self._send(200, {"ok": ok, "tab": status})
                return
            if path == "/api/queue":
                payload = self._read_json()
                job_id = str(payload.get("job_id") or "")
                resume_path = _validate_resume_path(str(payload.get("resume_path") or ""))
                decision = job_catalog.queue_add(
                    job_id, resume_path=resume_path,
                    resume_filename=str(payload.get("resume_filename") or ""),
                )
                self._send(200, decision) if decision else self._send(404, {"error": "岗位不存在"})
                return
            if path.startswith("/api/queue/") and path.endswith("/dequeue"):
                job_id = path.removeprefix("/api/queue/").removesuffix("/dequeue")
                decision = job_catalog.update_decision(job_id, {"queue_status": ""}, db_path=None)
                self._send(200, {"ok": True, "decision": decision})
                return
            if path.startswith("/api/decisions/"):
                job_id = path.removeprefix("/api/decisions/")
                payload = self._read_json()
                changes = {}
                for field in ("favorite", "disliked"):
                    if field in payload:
                        changes[field] = 1 if payload[field] else 0
                if payload.get("fit_hint") in {"high", "medium", "unknown", "low", ""}:
                    changes["fit_hint"] = payload.get("fit_hint")
                if not changes:
                    raise ApiError(400, "没有可更新的决策字段")
                decision = job_catalog.update_decision(job_id, changes, db_path=None)
                self._send(200, {"ok": True, "decision": decision}) if decision else \
                    self._send(404, {"error": "岗位不存在"})
                return
            if path.startswith("/api/private/duplicates/"):
                candidate_id = int(path.rsplit("/", 1)[-1])
                payload = self._read_json()
                result = job_catalog.resolve_duplicate(
                    candidate_id, str(payload.get("resolution") or ""),
                    keep=str(payload.get("keep") or ""),
                )
                self._send(200, {"ok": True, "candidate": result}) if result else \
                    self._send(404, {"error": "候选不存在"})
                return
            raise ApiError(404, "接口不存在")
        except (ApiError, ConsumerError) as e:
            self._send(e.status, {"error": e.args[0]})
        except (ValueError, json.JSONDecodeError) as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": f"本机数据操作失败: {e}"})

    def do_DELETE(self) -> None:  # noqa: N802
        try:
            if not self._same_origin() or PUBLIC_MODE:
                raise ApiError(404, "接口不存在")
            path = urlparse(self.path).path
            if path.startswith("/api/queue/"):
                job_id = path.removeprefix("/api/queue/")
                decision = job_catalog.update_decision(
                    job_id, {"queue_status": "", "resume_path": "", "resume_filename": ""},
                    db_path=None)
                self._send(200, {"ok": True, "decision": decision}) if decision else \
                    self._send(404, {"error": "岗位不存在"})
                return
            raise ApiError(404, "接口不存在")
        except ApiError as e:
            self._send(e.status, {"error": e.args[0]})

    def do_PATCH(self) -> None:  # noqa: N802
        try:
            if not self._same_origin() or PUBLIC_MODE:
                raise ApiError(404, "接口不存在")
            path = urlparse(self.path).path
            payload = self._read_json()
            if path.startswith("/api/applications/"):
                app_id = path.removeprefix("/api/applications/")
                if consumer_store.preparation(app_id) and "status" in payload:
                    existing = application_store.get_application(app_id)
                    attempt = consumer_store.attempt(app_id) or {}
                    followup = {"interview", "offer", "hired", "rejected", "no_response", "offer_declined", "withdrawn"}
                    if payload["status"] != (existing or {}).get("status") and not (attempt.get("outcome") in {"submitted", "user_confirmed"} and payload["status"] in followup):
                        raise ApiError(409, "请在申请详情中处理本次准备或核实提交结果")
                app = application_store.update_application(app_id, payload)
                if app is None:
                    raise ApiError(404, "岗位不存在")
                if payload.get("source") == "user_reported":
                    app = application_store.update_application(
                        app_id, {"notes": (app.get("notes") or "")}, db_path=None)
                _sync_tracker(app)
                self._send(200, {"ok": True, "application": app})
                return
            if path.startswith("/api/queue/"):
                job_id = path.removeprefix("/api/queue/")
                changes = {k: v for k, v in payload.items()
                           if k in {"queue_status", "queue_reason", "resume_path", "resume_filename"}}
                if "resume_path" in changes:
                    changes["resume_path"] = _validate_resume_path(str(changes["resume_path"]))
                if "queue_status" in changes and str(changes["queue_status"]) not in QUEUE_STATUSES:
                    raise ApiError(400, f"未知队列状态: {changes['queue_status']}")
                decision = job_catalog.update_decision(job_id, changes, db_path=None)
                self._send(200, {"ok": True, "decision": decision}) if decision else \
                    self._send(404, {"error": "岗位不存在"})
                return
            if path.startswith("/api/requirements/"):
                requirement_id = path.removeprefix("/api/requirements/")
                item = form_learning.resolve_requirement(
                    requirement_id, str(payload.get("action") or ""),
                    profile_path=str(payload.get("profile_path") or ""), value=payload.get("value"),
                )
                self._send(200, {"ok": True, "requirement": item})
                return
            raise ApiError(404, "接口不存在")
        except ApiError as e:
            self._send(e.status, {"error": e.args[0]})
        except (ValueError, json.JSONDecodeError) as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            self._send(500, {"error": f"本机数据操作失败: {e}"})


def _wait_for_frontend(url: str, timeout_s: int = 90) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                return response.status == 200
        except Exception:
            time.sleep(1)
    return False


def run(api_port: int = 8765, frontend_port: int = 4173, *, api_only: bool = False,
        open_browser: bool = True, prod: bool = False) -> int:
    config.ensure_dirs()
    consumer_store.recover()
    job_tasks.start_worker()
    imported = application_store.import_existing_sources()
    learned = form_learning.import_historical_snapshots()
    server = ThreadingHTTPServer(("127.0.0.1", api_port), DashboardHandler)
    print(
        f"数据已同步：seen_jobs {imported['seen_jobs']} 条，"
        f"apply_log {imported['apply_log']} 条，tracker {imported['tracker']} 条"
    )
    print(f"表单学习：历史运行 {learned['runs']} 次，字段 {learned['fields']} 项")
    print(f"本机 API: http://127.0.0.1:{api_port}/api/jobs")
    if api_only:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()
        return 0

    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        print("未找到 npm，无法启动网页；可先用 --api-only 检查数据层")
        return 2
    dashboard_dir = config.AUTOMATION_DIR / "dashboard"
    script = "start" if prod else "dev"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    frontend_url = f"http://127.0.0.1:{frontend_port}/"
    process = subprocess.Popen(
        [npm, "run", script, "--", "--hostname", "127.0.0.1", "--port", str(frontend_port)],
        cwd=dashboard_dir,
    )
    try:
        if _wait_for_frontend(frontend_url):
            print(f"{'岗位发现 + 求职进度' if not prod else '生产构建'}: {frontend_url}")
            if open_browser:
                webbrowser.open(frontend_url)
        else:
            print("网页启动超时，请查看上方前端输出")
            return 3
        return process.wait()
    except KeyboardInterrupt:
        return 0
    finally:
        process.terminate()
        server.shutdown()
        server.server_close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="启动本机求职进度与岗位发现控制台")
    parser.add_argument("--api-port", type=int, default=8765)
    parser.add_argument("--frontend-port", type=int, default=4173)
    parser.add_argument("--api-only", action="store_true")
    parser.add_argument("--prod", action="store_true", help="启动生产构建（先运行 npm run build）")
    parser.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args(argv)
    return run(args.api_port, args.frontend_port, api_only=args.api_only,
               open_browser=not args.no_open, prod=args.prod)


if __name__ == "__main__":
    sys.exit(main())
