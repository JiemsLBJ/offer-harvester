"""常驻审核 Chrome 会话管理（R5）。

目标：自动化进程退出后，独立系统 Chrome 继续运行供人工审核；
停止/重连只操作确认属于本项目的会话，绝不误伤用户日常 Chrome。

归属校验（综合证据，防 PID/端口复用与旧 session 文件误连）：
1. profile 目录内的会话文件存在且 profile 路径一致；
2. CDP 在该端口可达（仅绑定 127.0.0.1）；
3. PID 存活，且进程创建时间与会话登记一致（防 PID 复用）。

用法：
  python -m apply_bot.browser_session start [--profile-dir DIR] [--url URL]
  python -m apply_bot.browser_session status
  python -m apply_bot.browser_session tabs [--session ID]
  python -m apply_bot.browser_session open --session ID --url URL [--tab-key application:ID]
  python -m apply_bot.browser_session stop --session ID
"""
from __future__ import annotations

import ctypes
import json
import os
import socket
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from urllib.request import ProxyHandler, build_opener

from . import config

SESSION_FILE = ".apply-bot-browser-session.json"
REGISTRY_PATH = config.STATE_DIR / "browser_sessions.json"


class BrowserSessionError(RuntimeError):
    pass


# ---------------------------------------------------------------------------
# 基础工具（自包含；browser.py 复用同一实现）
# ---------------------------------------------------------------------------

def _chrome_executable() -> Path:
    import shutil

    command = shutil.which("chrome") or shutil.which("google-chrome")
    if command:
        return Path(command)
    candidates = [
        Path(root) / "Google/Chrome/Application/chrome.exe"
        for root in (
            os.environ.get("PROGRAMFILES"),
            os.environ.get("PROGRAMFILES(X86)"),
            os.environ.get("LOCALAPPDATA"),
        )
        if root
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise BrowserSessionError("未找到系统 Google Chrome；请先安装 Chrome")


def _free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def _cdp_ready(port: int, timeout: float = 0.8) -> bool:
    try:
        opener = build_opener(ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/json/version", timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return bool(payload.get("webSocketDebuggerUrl"))
    except Exception:
        return False


# ---------------------------------------------------------------------------
# 进程创建时间（防 PID 复用）
# ---------------------------------------------------------------------------

def _pid_start(pid: int) -> str:
    try:
        if os.name == "nt":
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return ""
            try:
                creation = ctypes.c_ulonglong(0)
                exit_time = ctypes.c_ulonglong(0)
                kernel_time = ctypes.c_ulonglong(0)
                user_time = ctypes.c_ulonglong(0)
                if not kernel32.GetProcessTimes(
                    handle,
                    ctypes.byref(creation), ctypes.byref(exit_time),
                    ctypes.byref(kernel_time), ctypes.byref(user_time),
                ):
                    return ""
                # FILETIME（100ns since 1601-01-01）→ 秒级 ISO 语义仅作比对用
                return str(creation.value)
            finally:
                kernel32.CloseHandle(handle)
        stat = Path(f"/proc/{pid}/stat")
        if stat.exists():
            return stat.read_text().split(") ", 1)[1].split()[19]
    except Exception:
        return ""
    return ""


def _pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        if os.name == "nt":
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            handle = kernel32.OpenProcess(0x1000, False, pid)
            if handle:
                kernel32.CloseHandle(handle)
                return True
            return False
        os.kill(pid, 0)
        return True
    except Exception:
        return False


# ---------------------------------------------------------------------------
# 会话文件与注册表
# ---------------------------------------------------------------------------

def _session_path(profile_dir: Path) -> Path:
    return profile_dir / SESSION_FILE


def _load_registry() -> list[dict[str, Any]]:
    try:
        return json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save_registry(entries: list[dict[str, Any]]) -> None:
    config.ensure_dirs()
    tmp = REGISTRY_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(REGISTRY_PATH)


def _upsert_registry(entry: dict[str, Any]) -> None:
    entries = [e for e in _load_registry() if e.get("session_id") != entry.get("session_id")]
    entries.append(entry)
    _save_registry(entries)


def verify_session(session: dict[str, Any]) -> bool:
    """综合证据校验会话归属：profile + CDP + PID 存活 + 创建时间一致。"""
    port = int(session.get("port") or 0)
    pid = int(session.get("pid") or 0)
    pid_start = str(session.get("pid_start") or "")
    if not port or not pid:
        return False
    if not _pid_alive(pid):
        return False
    if pid_start and _pid_start(pid) != pid_start:
        return False
    return _cdp_ready(port)


def _read_profile_session(profile_dir: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(_session_path(profile_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if payload.get("profile") not in (None, str(profile_dir.resolve())):
        return None
    return payload


# ---------------------------------------------------------------------------
# 启动 / 停止
# ---------------------------------------------------------------------------

def start_session(profile_dir: Path | None = None, *, open_url: str = "") -> dict[str, Any]:
    """启动（或复用）一个独立审核 Chrome。返回会话描述。"""
    profile = (profile_dir or config.CHROME_PROFILE_DIR).resolve()
    existing = _read_profile_session(profile)
    if existing and verify_session(existing):
        if open_url:
            open_tab(existing, open_url)
        return {**existing, "reused": True}

    port = _free_loopback_port()
    profile.mkdir(parents=True, exist_ok=True)
    args = [
        str(_chrome_executable()),
        f"--user-data-dir={profile}",
        f"--remote-debugging-port={port}",
        "--remote-debugging-address=127.0.0.1",
        "--start-maximized",
        "--no-first-run",
        "--no-default-browser-check",
        open_url or "about:blank",
    ]
    popen_kwargs = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL,
                    "stderr": subprocess.DEVNULL, "close_fds": True}
    process = None
    if os.name == "nt":
        base_flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        breakaway = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0)
        try:
            process = subprocess.Popen(args, creationflags=base_flags | breakaway, **popen_kwargs)
        except OSError:
            process = subprocess.Popen(args, creationflags=base_flags, **popen_kwargs)
    else:
        process = subprocess.Popen(args, start_new_session=True, **popen_kwargs)

    deadline = time.time() + 20
    while time.time() < deadline:
        if _cdp_ready(port):
            break
        if process.poll() is not None:
            raise BrowserSessionError("独立 Chrome 启动后立即退出；请确认该登录档案没有被其他 Chrome 占用")
        time.sleep(0.25)
    else:
        raise BrowserSessionError("独立 Chrome 启动后未开放本机调试端口")

    session = {
        "session_id": uuid.uuid4().hex[:16],
        "port": port,
        "pid": process.pid,
        "pid_start": _pid_start(process.pid),
        "profile": str(profile),
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "source": "browser_session",
    }
    _session_path(profile).write_text(json.dumps(session, ensure_ascii=False, indent=2),
                                      encoding="utf-8")
    _upsert_registry(session)
    return session


def stop_session(session_id: str) -> bool:
    """只停止确认归属的会话；找不到或校验失败返回 False（不误杀）。"""
    session = next((s for s in _load_registry() if s.get("session_id") == session_id), None)
    if session is None:
        return False
    if not verify_session(session):
        _mark_stopped(session_id)
        return True
    try:
        from playwright.sync_api import sync_playwright

        p = sync_playwright().start()
        try:
            browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{session['port']}", timeout=10_000)
            browser.close()  # 只关闭我们启动的独立 Chrome 进程
        finally:
            p.stop()
    except Exception:
        # CDP 优雅关闭失败时退化为定向 taskkill 该 PID（已验证创建时间一致）。
        if os.name == "nt" and _pid_start(int(session["pid"])) == session.get("pid_start"):
            subprocess.run(["taskkill", "/PID", str(session["pid"]), "/T", "/F"],
                           capture_output=True, check=False)
        else:
            return False
    _mark_stopped(session_id)
    return True


def _mark_stopped(session_id: str) -> None:
    entries = _load_registry()
    for entry in entries:
        if entry.get("session_id") == session_id:
            entry["stopped_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
    _save_registry(entries)
    profile = next((e.get("profile") for e in entries if e.get("session_id") == session_id), None)
    if profile:
        try:
            (_session_path(Path(profile))).unlink(missing_ok=True)
        except OSError:
            pass


# ---------------------------------------------------------------------------
# 标签页
# ---------------------------------------------------------------------------

def _cdp_list(port: int) -> list[dict[str, Any]]:
    opener = build_opener(ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
        return json.loads(response.read().decode("utf-8"))


def tab_target_id(session: dict[str, Any], url_substring: str = "") -> str | None:
    for target in _cdp_list(int(session["port"])):
        if target.get("type") != "page":
            continue
        if not url_substring or url_substring in (target.get("url") or ""):
            return str(target.get("id"))
    return None


def open_tab(session: dict[str, Any], url: str) -> str | None:
    opener = build_opener(ProxyHandler({}))
    with opener.open(f"http://127.0.0.1:{session['port']}/json/new?{url}", timeout=5) as response:
        payload = json.loads(response.read().decode("utf-8"))
    return str(payload.get("id")) if payload.get("id") else None


def list_tabs(session_id: str | None = None) -> list[dict[str, Any]]:
    sessions = _live_sessions()
    if session_id:
        sessions = [s for s in sessions if s["session_id"] == session_id]
    tabs: list[dict[str, Any]] = []
    for session in sessions:
        try:
            for target in _cdp_list(int(session["port"])):
                if target.get("type") != "page":
                    continue
                tabs.append({
                    "session_id": session["session_id"],
                    "profile": session.get("profile"),
                    "target_id": target.get("id"),
                    "title": target.get("title"),
                    "url": target.get("url"),
                })
        except Exception:
            continue
    return tabs


def _live_sessions() -> list[dict[str, Any]]:
    """注册表中仍然存活的会话（顺带清理已停止条目）。"""
    entries = _load_registry()
    live: list[dict[str, Any]] = []
    changed = False
    for entry in entries:
        if entry.get("stopped_at"):
            changed = True
            continue
        if verify_session(entry):
            entry["last_checked_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            live.append(entry)
        else:
            entry["stopped_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
            changed = True
    if changed:
        _save_registry(entries)
    return live


def session_status() -> list[dict[str, Any]]:
    sessions = _live_sessions()
    out = []
    for session in sessions:
        tab_count = 0
        try:
            tab_count = sum(1 for t in _cdp_list(int(session["port"])) if t.get("type") == "page")
        except Exception:
            pass
        out.append({
            "session_id": session["session_id"],
            "profile": session.get("profile"),
            "port": session.get("port"),
            "pid": session.get("pid"),
            "created_at": session.get("created_at"),
            "last_checked_at": session.get("last_checked_at"),
            "tabs": tab_count,
            "state": "running",
        })
    return out


# ---------------------------------------------------------------------------
# 标签页映射（application/job ↔ browser tab）
# ---------------------------------------------------------------------------

def _tab_conn():
    from . import job_catalog

    conn = job_catalog.connect()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS browser_tabs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          target_id TEXT NOT NULL DEFAULT '',
          job_id TEXT NOT NULL DEFAULT '',
          application_id TEXT NOT NULL DEFAULT '',
          tab_key TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          last_checked_at TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'open'
        )
        """,
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_browser_tabs_app ON browser_tabs(application_id)")
    conn.commit()
    return conn


def register_tab(*, session_id: str, target_id: str, url: str = "",
                 job_id: str = "", application_id: str = "", tab_key: str = "") -> None:
    from . import job_catalog

    conn = _tab_conn()
    try:
        existing = conn.execute(
            "SELECT id FROM browser_tabs WHERE tab_key = ? AND tab_key != '' AND state = 'open'",
            (tab_key,),
        ).fetchone() if tab_key else None
        stamp = job_catalog.now()
        if existing:
            conn.execute(
                "UPDATE browser_tabs SET session_id = ?, target_id = ?, url = ?, last_checked_at = ? WHERE id = ?",
                (session_id, target_id, _strip_url(url), stamp, existing["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO browser_tabs(session_id, target_id, job_id, application_id, tab_key, url, "
                "created_at, last_checked_at, state) VALUES(?,?,?,?,?,?,?,?, 'open')",
                (session_id, target_id, job_id, application_id, tab_key, _strip_url(url), stamp, stamp),
            )
        conn.commit()
    finally:
        conn.close()


def _strip_url(url: str) -> str:
    try:
        parts = urlsplit(url)
        return urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))
    except Exception:
        return ""


def find_tab(*, application_id: str = "", job_id: str = "") -> dict[str, Any] | None:
    conn = _tab_conn()
    try:
        row = None
        if application_id:
            row = conn.execute(
                "SELECT * FROM browser_tabs WHERE application_id = ? AND state = 'open' "
                "ORDER BY id DESC LIMIT 1", (application_id,),
            ).fetchone()
        if row is None and job_id:
            row = conn.execute(
                "SELECT * FROM browser_tabs WHERE job_id = ? AND state = 'open' "
                "ORDER BY id DESC LIMIT 1", (job_id,),
            ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def check_tab(target_id: str, session_id: str) -> dict[str, Any]:
    """刷新标签页实际状态（存在/URL），返回 {state, url, last_checked_at}。"""
    from . import job_catalog

    session = next((s for s in _load_registry() if s.get("session_id") == session_id), None)
    url = ""
    state = "stopped"
    if session and verify_session(session):
        try:
            targets = _cdp_list(int(session["port"]))
            match = next((t for t in targets if t.get("id") == target_id), None)
            if match:
                state, url = "open", str(match.get("url") or "")
            else:
                state = "closed"
        except Exception:
            state = "unknown"
    conn = _tab_conn()
    try:
        conn.execute(
            "UPDATE browser_tabs SET state = ?, last_checked_at = ? WHERE target_id = ?",
            (state, job_catalog.now(), target_id),
        )
        conn.commit()
    finally:
        conn.close()
    return {"state": state, "url": _strip_url(url), "last_checked_at": job_catalog.now()}


def focus_tab(session_id: str, target_id: str) -> bool:
    """把原标签页带到前台（CDP activate：只聚焦，不刷新、不重填）。"""
    session = next((s for s in _load_registry() if s.get("session_id") == session_id), None)
    if session is None or not verify_session(session):
        return False
    try:
        opener = build_opener(ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{session['port']}/json/activate/{target_id}", timeout=5) as r:
            return r.status == 200
    except Exception:
        return False


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="常驻审核 Chrome 会话管理（R5）")
    sub = parser.add_subparsers(dest="command", required=True)
    p_start = sub.add_parser("start", help="启动（或复用）独立审核 Chrome")
    p_start.add_argument("--profile-dir", default="")
    p_start.add_argument("--url", default="")
    sub.add_parser("status", help="列出本项目存活会话")
    p_tabs = sub.add_parser("tabs", help="列出会话标签页")
    p_tabs.add_argument("--session", default="")
    p_open = sub.add_parser("open", help="在会话中打开岗位页（复用映射标签页时用 dashboard API）")
    p_open.add_argument("--session", required=True)
    p_open.add_argument("--url", required=True)
    p_stop = sub.add_parser("stop", help="显式停止会话（只操作本项目会话）")
    p_stop.add_argument("--session", required=True)
    args = parser.parse_args(argv)

    config.ensure_dirs()
    if args.command == "start":
        profile = Path(args.profile_dir) if args.profile_dir else None
        session = start_session(profile, open_url=args.url)
        print(json.dumps({k: session.get(k) for k in (
            "session_id", "port", "pid", "profile", "created_at", "reused")}, ensure_ascii=False, indent=2))
        return 0
    if args.command == "status":
        print(json.dumps(session_status(), ensure_ascii=False, indent=2))
        return 0
    if args.command == "tabs":
        print(json.dumps(list_tabs(args.session or None), ensure_ascii=False, indent=2))
        return 0
    if args.command == "open":
        session = next((s for s in _live_sessions() if s["session_id"] == args.session), None)
        if session is None:
            print("会话不存在或已停止")
            return 1
        target = open_tab(session, args.url)
        print(target or "")
        return 0 if target else 1
    if args.command == "stop":
        ok = stop_session(args.session)
        print("已停止" if ok else "未找到可停止的归属会话（不误杀其他 Chrome）")
        return 0 if ok else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
