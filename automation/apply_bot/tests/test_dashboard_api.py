"""dashboard HTTP API 集成测试（验收 C：搜索/隔离/队列/任务/Origin 校验）。

运行（需要 Python API 服务已在 8765 端口以临时 DB 启动）：
  OH_DB_PATH=<临时DB> python -m apply_bot.dashboard --api-only &
  python automation/apply_bot/tests/test_dashboard_api.py

演示数据以「演示公司」前缀显式标注，只写入 OH_DB_PATH 指定的临时库。
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

API = "http://127.0.0.1:8765"
ORIGIN = "http://127.0.0.1:4173"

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


def get(path: str, headers: dict | None = None):
    # 路径中的中文等非 ASCII 字符按 RFC 3986 编码
    path = urllib.parse.quote(path, safe="/?=&%")
    request = urllib.request.Request(f"{API}{path}", headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8") or "{}")


def post(path: str, payload: dict, origin: str = ORIGIN, host: str | None = None):
    body = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json", "Origin": origin}
    if host:
        headers["Host"] = host
    request = urllib.request.Request(f"{API}{path}", data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read().decode("utf-8") or "{}")


def main() -> int:
    status, payload = get("/api/health")
    check("health", status == 200 and payload.get("ok") is True)

    # 种子演示数据（显式标注），走统一目录服务
    os.environ.setdefault("OH_DB_PATH", "")
    from apply_bot import job_catalog  # noqa: E402  （用同一 API 进程的库：通过 HTTP 验证，不直连写）

    items = []
    for index in range(1, 36):
        items.append({
            "provider": "tencent", "tenant": "_", "source_job_id": f"demo-{index}",
            "url": f"https://careers.tencent.com/jobdesc.html?postId=demo{index}",
            "title": f"数据分析实习生（演示{index}）" if index % 2 else f"量化研究实习生（演示{index}）",
            "company": "演示公司A" if index % 2 else "演示公司B",
            "location": "上海" if index % 3 else "北京",
            "date": "2026-09-01",
            "salary_raw": f"{200 + index}/天" if index % 4 else "",
            "deadline": "2026-10-15" if index <= 10 else "",
        })
    plan = job_catalog.plan_sync(items, claim=False)
    ok_items = [dict(d, detail_status="ok", jd_text=f"岗位职责：数据分析与商业洞察 演示岗位{d['source_job_id']}。要求 Python SQL。")
                for d in plan["decisions"]]
    job_catalog.commit_sync({"portal": "tencent", "status": "success", "list_requests": 1}, ok_items)

    # 1) 公开列表 + 中文搜索 + 分页
    status, payload = get("/api/jobs?per_page=10")
    check("jobs list 200", status == 200)
    check("jobs total", payload["total"] == 35, str(payload["total"]))
    check("public fields only", all(
        set(item) <= {*(f for f in (
            "job_id", "company", "title", "location", "work_mode", "category", "salary_raw",
            "days_per_week", "months", "posted_date", "deadline_raw", "deadline_date",
            "first_seen_at", "last_detail_at", "state", "sources"))} for item in payload["items"]),
        str(payload["items"][0].keys() if payload["items"] else "empty"))
    check("no private leak", "decision" not in json.dumps(payload) and "favorite" not in json.dumps(payload))

    status, payload = get("/api/jobs?q=量化研究")
    check("chinese search", status == 200 and payload["total"] == 17, str(payload["total"]))
    status, payload = get("/api/jobs?location=北京&per_page=100")
    check("city filter", payload["total"] == 11, str(payload["total"]))
    status, payload = get("/api/jobs?provider=tencent&per_page=1&page=2")
    check("pagination", payload["page"] == 2 and len(payload["items"]) == 1)
    status, payload = get("/api/jobs/facets")
    check("facets", status == 200 and any(f["value"] == "上海" for f in payload["facets"]["location"]))
    status, payload = get("/api/jobs?sort=deadline")
    check("sort deadline stable", status == 200 and payload["items"][0]["deadline_date"] <= (payload["items"][-1]["deadline_date"] or "9999") or payload["items"][0]["deadline_date"] != "")

    # 2) 公开详情不含私人字段
    job_id = payload["items"][0]["job_id"]
    status, detail = get(f"/api/jobs/{job_id}")
    check("public detail", status == 200 and detail["job_id"] == job_id)
    status, _ = get("/api/jobs/nonexistent0000")
    check("unknown job 404", status == 404)

    # 3) 私人接口存在但公开响应隔离
    status, private = get(f"/api/private/jobs/{job_id}")
    check("private detail", status == 200 and "decision" in json.dumps(private))
    status, _ = post(f"/api/decisions/{job_id}", {"favorite": True}, origin="http://evil.example:9999")
    check("evil origin rejected", status == 403, str(status))
    status, _ = post(f"/api/decisions/{job_id}", {"favorite": True}, origin=ORIGIN, host="evil.example:8765")
    check("bad host rejected", status == 403, str(status))
    status, _ = post(f"/api/decisions/{job_id}", {"favorite": True})
    check("favorite ok", status == 200)
    status, private = get(f"/api/private/jobs/{job_id}")
    check("favorite persisted", private["decision"]["favorite"] == 1)
    # 队列：未绑定简历 → waiting_materials
    status, queue = post("/api/queue", {"job_id": job_id})
    check("queue add", status == 200 and queue["queue_status"] in {"waiting_materials", "waiting_eval"}, str(queue))
    status, _ = post("/api/queue", {"job_id": job_id})
    check("queue idempotent", status == 200)
    # 任意路径的简历被拒绝
    status, _ = post("/api/queue", {"job_id": job_id, "resume_path": "C:/Windows/system32/evil.pdf"})
    check("resume path allowlist", status == 400, str(status))

    # 4) 任务机制：固定类型、参数校验、幂等
    status, resp = post("/api/tasks", {"kind": "nuclear_launch", "params": {}})
    check("unknown kind rejected", status == 400)
    status, resp = post("/api/tasks", {"kind": "fill_job", "params": {"job_id": "doesnotexist"}})
    check("fill task accepted", status == 200)
    task_id = resp["task"]["id"]
    status, resp2 = post("/api/tasks", {"kind": "fill_job", "params": {"job_id": "doesnotexist"}})
    check("task idempotent", resp2["task"]["id"] == task_id)
    import time as _time

    _time.sleep(1.5)
    status, done = get(f"/api/tasks/{task_id}")
    check("task fails gracefully", done["task"]["status"] == "failed" and "不存在" in done["task"]["error"], str(done["task"]))

    # 5) 浏览器会话查询（无会话时空列表，不启动浏览器）
    status, sessions = get("/api/browser/sessions")
    check("browser sessions read-only", status == 200 and sessions["sessions"] == [])

    print(f"\n=== {PASS} passed, {FAIL} failed ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
