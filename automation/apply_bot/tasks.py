"""本机后台任务机制（R7）。

目标：耗时爬取 / 填表任务不阻塞普通 HTTP 请求。请求返回 task ID，后台
线程串行执行，前端轮询进度；失败状态可恢复可见。

约束：
- 只执行本模块登记的固定任务类型，参数经校验；绝不接受网页传入的
  shell 命令、可执行文件或任意路径。
- 同一 (kind, key) 幂等：pending/running 时重复请求返回同一 task ID。
- 浏览器申请任务天然串行（单 worker），同一申请同时只有一个自动化任务。
- 任务状态持久化到 state/tasks.json；服务重启时上一进程遗留的 running
  标记为 interrupted（不伪造完成）。

各任务类型的执行体见 ``job_tasks.py``。
"""
from __future__ import annotations

import json
import queue
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from . import config

TASKS_PATH = config.STATE_DIR / "tasks.json"

TASK_KINDS = {
    "fill_job": {"params": {"job_id": str}},
    "refresh_source": {"params": {"source": str, "keyword": str, "location": str}},
    "prepare_application": {"params": {"application_id": str, "run_id": str}},
    "review_application": {"params": {"application_id": str, "run_id": str}},
    "submit_application": {"params": {"application_id": str, "run_id": str, "review_id": str}},
}

_lock = threading.RLock()
_queue: "queue.Queue[str]" = queue.Queue()
_tasks: dict[str, dict[str, Any]] = {}
_worker: threading.Thread | None = None
_started = False


def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _load_persisted() -> None:
    try:
        payload = json.loads(TASKS_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    for task_id, task in (payload.get("tasks") or {}).items():
        if task.get("status") in {"queued", "running"}:
            task["status"] = "interrupted"
            task["error"] = "服务重启导致任务中断；请重新发起"
        _tasks[task_id] = task


def _persist() -> None:
    with _lock:
        config.ensure_dirs()
        tmp = TASKS_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"tasks": _tasks}, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(TASKS_PATH)


def start_worker() -> None:
    """在 dashboard 服务进程启动时调用一次。"""
    global _worker, _started
    with _lock:
        if _started:
            return
        _load_persisted()
        _started = True
    _worker = threading.Thread(target=_run_worker, name="oh-task-worker", daemon=True)
    _worker.start()


def _run_worker() -> None:
    while True:
        task_id = _queue.get()
        task = _tasks.get(task_id)
        if task is None:
            continue
        task["status"] = "running"
        task["started_at"] = _now()
        try:
            _persist()
            runner = _resolve_runner(task)
            result = runner(task["params"], lambda message: _progress(task_id, message))
            task["status"] = "succeeded" if not result.get("partial") else "partial"
            task["result"] = result
        except Exception as error:  # noqa: BLE001
            task["status"] = "failed"
            task["error"] = f"{type(error).__name__}: {error}"
        task["finished_at"] = _now()
        try:
            _persist()
        except OSError:
            # The in-memory failure remains visible; a disk error must not kill the worker.
            task["status"] = "failed"
            task["error"] = "任务记录未能写入磁盘，请检查可用空间和文件权限后继续"
        _queue.task_done()


def _progress(task_id: str, message: str) -> None:
    task = _tasks.get(task_id)
    if task is not None:
        detail = {"stage": str(message.get("stage", "")), "message": str(message.get("message", ""))[:500]} if isinstance(message, dict) else {"message": str(message)[:500]}
        task.setdefault("progress", []).append({"ts": _now(), **detail})
        if len(task["progress"]) > 200:
            task["progress"] = task["progress"][-200:]
        _persist()


def _resolve_runner(task: dict[str, Any]) -> Callable[[dict, Callable[[str], None]], dict]:
    kind = task["kind"]
    if kind == "prepare_application":
        from .consumer import run_preparation
        return run_preparation
    if kind in {"review_application", "submit_application"}:
        from .consumer_browser import run_review, run_submit
        return run_review if kind == "review_application" else run_submit
    if kind == "fill_job":
        from . import job_tasks

        return job_tasks.run_fill_job
    if kind == "refresh_source":
        from . import job_tasks

        return job_tasks.run_refresh_source
    raise ValueError(f"未知任务类型 {kind}")


def submit_task(kind: str, params: dict[str, Any]) -> dict[str, Any]:
    """登记任务。只接受登记过的 kind 与已校验参数；幂等。"""
    if kind not in TASK_KINDS:
        raise ValueError(f"不支持的任务类型: {kind}")
    expected = TASK_KINDS[kind]["params"]
    clean: dict[str, Any] = {}
    for name, typ in expected.items():
        value = params.get(name)
        if value is None:
            continue
        if typ is str and not isinstance(value, str):
            raise ValueError(f"参数 {name} 必须是字符串")
        if typ is str and len(value) > 300:
            raise ValueError(f"参数 {name} 过长")
        clean[name] = value
    if kind == "fill_job" and not clean.get("job_id"):
        raise ValueError("fill_job 需要 job_id")
    if kind == "refresh_source" and not clean.get("source"):
        raise ValueError("refresh_source 需要 source")
    if kind in {"prepare_application", "review_application", "submit_application"}:
        if not clean.get("application_id") or not clean.get("run_id") or (kind == "submit_application" and not clean.get("review_id")):
            raise ValueError("缺少申请或本次准备身份")
    key = f"{kind}:{clean.get('application_id') or clean.get('job_id') or clean.get('source')}:{clean.get('run_id') or clean.get('keyword') or ''}:{clean.get('review_id') or ''}"
    with _lock:
        for task in _tasks.values():
            if task.get("idempotency_key") == key and task.get("status") in {"queued", "running"}:
                return task
        task_id = uuid.uuid4().hex[:20]
        task = {
            "id": task_id,
            "kind": kind,
            "params": clean,
            "idempotency_key": key,
            "status": "queued",
            "progress": [],
            "created_at": _now(),
        }
        _tasks[task_id] = task
        try:
            _persist()
        except Exception:
            _tasks.pop(task_id, None)
            raise
    _queue.put(task_id)
    return task


def get_task(task_id: str) -> dict[str, Any] | None:
    return _tasks.get(task_id)


def list_tasks(limit: int = 50) -> list[dict[str, Any]]:
    tasks = sorted(_tasks.values(), key=lambda t: t.get("created_at") or "", reverse=True)
    return tasks[: max(1, min(limit, 200))]


def active_fill_job_ids() -> set[str]:
    return {
        t["params"].get("job_id")
        for t in _tasks.values()
        if t.get("kind") == "fill_job" and t.get("status") in {"queued", "running"}
    }
