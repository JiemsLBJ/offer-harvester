"""D2 metadata in the existing SQLite; applications and profiles stay canonical."""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from . import application_store, config, job_catalog

LOCK = threading.RLock()
TERMINAL = {"applied", "submitted", "submission_unknown", "interview", "offer", "hired",
            "rejected", "no_response", "offer_declined", "withdrawn"}


class ConsumerError(ValueError):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def stamp() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def uid() -> str:
    return uuid.uuid4().hex


def dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value: Any) -> str:
    return hashlib.sha256(dumps(value).encode()).hexdigest()


def file_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def atomic_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + "." + uid() + ".tmp")
    try:
        with temp.open("w", encoding="utf-8") as out:
            out.write(dumps(value))
            out.flush()
            os.fsync(out.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def connect():
    conn = application_store.connect()
    job_catalog.init_db(conn)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS consumer_preparations (
          application_id TEXT PRIMARY KEY REFERENCES applications(id),
          job_id TEXT NOT NULL UNIQUE REFERENCES jobs(job_id), payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS consumer_materials (
          id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES applications(id),
          job_id TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS consumer_imports (
          id TEXT PRIMARY KEY, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS consumer_reviews (
          id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES applications(id),
          state TEXT NOT NULL, expires_at REAL NOT NULL, payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS consumer_submission_attempts (
          application_id TEXT PRIMARY KEY REFERENCES applications(id),
          id TEXT NOT NULL UNIQUE, outcome TEXT NOT NULL, payload TEXT NOT NULL
        );
    """)
    return conn


def preparation(app_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT payload FROM consumer_preparations WHERE application_id=?", (app_id,)).fetchone()
        return json.loads(row[0]) if row else None


def save_preparation(app_id: str, patch: dict, *, run_id: str | None = None) -> dict:
    with LOCK, connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT payload FROM consumer_preparations WHERE application_id=?", (app_id,)).fetchone()
        old = json.loads(row[0]) if row else {}
        if run_id is not None and old.get("run_id") != run_id:
            raise ConsumerError("准备内容已更新，请查看最新进度", 409)
        value = {**old, **patch, "application_id": app_id, "updated_at": stamp()}
        conn.execute("INSERT INTO consumer_preparations VALUES(?,?,?) ON CONFLICT(application_id) DO UPDATE SET payload=excluded.payload",
                     (app_id, value["job_id"], dumps(value)))
        conn.commit()
        return value


def event(app_id: str, stage: str, message: str, *, run_id: str, **extra) -> dict:
    with LOCK:
        current = preparation(app_id) or {}
        history = current.get("events", []) + [{"stage": stage, "message": message, "at": stamp()}]
        return save_preparation(app_id, {"stage": stage, "message": message, "events": history[-100:], **extra}, run_id=run_id)


def attempt(app_id: str) -> dict | None:
    with connect() as conn:
        row = conn.execute("SELECT id,outcome,payload FROM consumer_submission_attempts WHERE application_id=?", (app_id,)).fetchone()
        return {**json.loads(row[2]), "id": row[0], "outcome": row[1]} if row else None


def ensure_unsubmitted(app: dict) -> None:
    if app.get("status") in TERMINAL or attempt(app["id"]):
        raise ConsumerError("该申请已有提交或结果记录，请查看回执或核实结果，不能再次提交", 409)


def material(material_id: str) -> dict:
    with connect() as conn:
        row = conn.execute("SELECT payload FROM consumer_materials WHERE id=?", (material_id,)).fetchone()
    if not row:
        raise ConsumerError("没有找到这份材料", 404)
    return json.loads(row[0])


def checked_material_path(value: dict) -> Path:
    path = Path(value["path"]).resolve()
    root = (config.CV_DIR / "generated").resolve()
    if not path.is_relative_to(root) or not path.is_file() or file_hash(path) != value["sha256"]:
        raise ConsumerError("简历文件已变化或丢失，请重新生成", 409)
    return path


def public_material(value: dict | None) -> dict | None:
    if not value:
        return None
    return {k: v for k, v in value.items() if k not in {"path", "snapshot", "photo_path"}}


def recover() -> None:
    """Restart never resumes an external action. Attempts remain locked."""
    with LOCK, connect() as conn:
        rows = conn.execute("SELECT application_id,payload FROM consumer_preparations").fetchall()
        for row in rows:
            value = json.loads(row[1])
            if value.get("stage") in {"queued", "assessing", "generating", "filling", "login_required", "checking", "submitting"}:
                has_attempt = conn.execute("SELECT 1 FROM consumer_submission_attempts WHERE application_id=?", (row[0],)).fetchone()
                value.update(stage="submission_unknown" if has_attempt else "interrupted",
                             message="提交结果需要核实" if has_attempt else "服务已重启，已保存的资料和材料仍在，请检查后继续",
                             run_id=uid(), updated_at=stamp())
                conn.execute("UPDATE consumer_preparations SET payload=? WHERE application_id=?", (dumps(value), row[0]))
        conn.execute("UPDATE consumer_reviews SET state='expired' WHERE state IN ('issued','reserved')")
        conn.execute("UPDATE consumer_submission_attempts SET outcome='unknown' WHERE outcome='attempting'")
        conn.commit()
