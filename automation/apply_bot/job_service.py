"""统一岗位服务的命令行入口（Bun 与 Python 共用的持久化通道）。

用法（JSON 经 stdin 进、stdout 出；与 ``automation/sync_seen.ts`` 配套）：

  python -m apply_bot.job_service plan     < items.json   [--refresh-details]
  python -m apply_bot.job_service commit   < batch.json
  python -m apply_bot.job_service ingest-seen [--db PATH]
  python -m apply_bot.job_service export-seen [--db PATH]
  python -m apply_bot.job_service export-public --out PATH [--limit N]

协议：
  plan   入参 {"items": [...]} → 出参 {"claim_token", "decisions":[{...item, job_id, action, plan_reason}]}
  commit 入参 {"run": {...}, "items": [...], "claim_token": "..."} → 出参 {"stats", "run_id"}
  item 关键字段：provider, tenant, source_job_id, url, title, company, location,
  date/posted_date, deadline/deadline_date, salary_raw, days_per_week, months,
  degree, category, work_mode, jd_text(列表或详情给出的 JD), detail_status(ok|failed|null),
  detail_error, list_updated_at。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from . import config, job_catalog
from .job_catalog import clean_text


def _read_stdin_json() -> dict[str, Any]:
    raw = sys.stdin.read()
    if not raw.strip():
        return {}
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        raise ValueError("输入必须是 JSON 对象")
    return payload


def cmd_plan(args: argparse.Namespace) -> int:
    payload = _read_stdin_json()
    result = job_catalog.plan_sync(
        payload.get("items") or [],
        refresh_details=bool(args.refresh_details),
        claim=not args.no_claims,
    )
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


def cmd_commit(args: argparse.Namespace) -> int:  # noqa: ARG001
    payload = _read_stdin_json()
    run = payload.get("run") or {}
    result = job_catalog.commit_sync(run, payload.get("items") or [], claim_token=payload.get("claim_token"))
    # 目录更新后再生兼容视图，保持 /rank、run_batch 可用。
    try:
        result["seen_view_entries"] = job_catalog.export_seen_view()
    except Exception as error:  # 视图失败不回滚目录写入
        result["seen_view_error"] = str(error)
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


def cmd_ingest_seen(args: argparse.Namespace) -> int:
    db_path = Path(args.db) if args.db else None
    result = job_catalog.ingest_seen_view(Path(args.path) if args.path else None, db_path=db_path)
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


def cmd_export_seen(args: argparse.Namespace) -> int:
    db_path = Path(args.db) if args.db else None
    count = job_catalog.export_seen_view(Path(args.path) if args.path else None, db_path=db_path)
    json.dump({"entries": count}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


def cmd_export_public(args: argparse.Namespace) -> int:
    """公开只读导出（R8）：显式字段白名单，绝不包含私人数据。"""
    result = job_catalog.list_jobs(db_path=Path(args.db) if args.db else None,
                                   per_page=args.limit, page=1)
    # list_jobs per_page 上限 100；导出完整集时循环翻页。
    items = list(result["items"])
    total = result["total"]
    page = 1
    while len(items) < min(total, args.limit):
        page += 1
        result = job_catalog.list_jobs(db_path=Path(args.db), per_page=100, page=page)
        items.extend(result["items"])
        if not result["items"]:
            break
    export = {
        "exported_at": job_catalog.now(),
        "kind": "offer-harvester-public-jobs",
        "count": len(items),
        "jobs": [
            {field: item.get(field) for field in job_catalog.PUBLIC_JOB_FIELDS if field != "jd_text"}
            | {"jd_text": job_catalog.clean_text(item.get("jd_text"))[:20000],
               "state": item.get("state"),
               "sources": [
                   {"provider": s.get("provider"), "url": s.get("url") or s.get("url_normalized")}
                   for s in item.get("sources") or []
               ]}
            for item in items
        ],
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(export, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    json.dump({"exported": export["count"], "path": str(out)}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="统一岗位目录服务（JSON over stdin/stdout）")
    sub = parser.add_subparsers(dest="command", required=True)
    p_plan = sub.add_parser("plan", help="两阶段第一步：判定哪些岗位需要详情请求")
    p_plan.add_argument("--refresh-details", action="store_true")
    p_plan.add_argument("--no-claims", action="store_true", help="预览：只读判定，不落租约行")
    p_plan.set_defaults(func=cmd_plan)
    p_commit = sub.add_parser("commit", help="两阶段第二步：事务式写入目录")
    p_commit.set_defaults(func=cmd_commit)
    p_ingest = sub.add_parser("ingest-seen", help="吸收 seen_jobs.json 的外部编辑（/rank）")
    p_ingest.add_argument("--path")
    p_ingest.add_argument("--db")
    p_ingest.set_defaults(func=cmd_ingest_seen)
    p_export = sub.add_parser("export-seen", help="从目录再生 seen_jobs.json 兼容视图")
    p_export.add_argument("--path")
    p_export.add_argument("--db")
    p_export.set_defaults(func=cmd_export_seen)
    p_public = sub.add_parser("export-public", help="导出公开只读岗位数据（字段白名单）")
    p_public.add_argument("--out", required=True)
    p_public.add_argument("--limit", type=int, default=5000)
    p_public.add_argument("--db")
    p_public.set_defaults(func=cmd_export_public)

    args = parser.parse_args(argv)
    config.ensure_dirs()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
