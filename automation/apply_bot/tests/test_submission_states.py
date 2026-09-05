"""提交与结果状态一致性测试（验收 B 状态机部分 + R6，无浏览器）。

覆盖：
- 点击提交但无明确回执 → submission_unknown（结果待核实），不虚报 submitted；
- submission_unknown / submitted 均阻止自动重试（run_batch 队列排除）；
- 明确回执可取代 unknown；filled/blocked 不得降级 unknown/submitted；
- 通用适配器未获得新的提交能力；确认关卡每次提交都要求新输入（不缓存 y）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
AUTOMATION_DIR = TESTS_DIR.parents[1]
sys.path.insert(0, str(AUTOMATION_DIR))

from apply_bot import config, state  # noqa: E402
from apply_bot.run_batch import build_queue  # noqa: E402

TMP = TESTS_DIR / ".tmp" / "submission"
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


def fresh_state() -> None:
    TMP.mkdir(parents=True, exist_ok=True)
    config.APPLY_LOG = TMP / "apply_log.json"
    config.TRACKER_CSV = TMP / "tracker.csv"
    config.APPLICATION_DB = TMP / "job_search.db"
    config.APPLY_LOG.unlink(missing_ok=True)
    (TMP / "seen.json").unlink(missing_ok=True)


def test_unknown_then_locked():
    fresh_state()
    entry = state.record("mock", "演示公司", "演示岗位", "https://mock.example/j/1",
                         "submission_unknown", error="已执行提交但未检测到明确回执")
    check("unknown recorded", entry["status"] == "submission_unknown")
    check("unknown locks resubmit", state.submission_locked("mock", "演示公司", "演示岗位"))
    check("unknown is not submitted", not state.is_submitted("mock", "演示公司", "演示岗位"))
    # 后续填写（重试填写 ≠ 再次提交）不覆盖 unknown
    again = state.record("mock", "演示公司", "演示岗位", "https://mock.example/j/1", "filled")
    check("filled does not downgrade unknown", again["status"] == "submission_unknown")
    # 明确回执取代 unknown
    resolved = state.record("mock", "演示公司", "演示岗位", "https://mock.example/j/1",
                            "submitted", receipt="系统提示：投递成功")
    check("receipt resolves unknown", resolved["status"] == "submitted")
    check("submitted locks resubmit", state.submission_locked("mock", "演示公司", "演示岗位"))
    # blocked 不降级 submitted
    blocked = state.record("mock", "演示公司", "演示岗位", "https://mock.example/j/1", "blocked")
    check("submitted not overwritten by blocked", blocked["status"] == "submitted")


def test_unknown_excluded_from_auto_queue():
    fresh_state()
    seen = TMP / "seen.json"
    seen.write_text(json.dumps({"seen": {
        "mock:1": {"portal": "mock", "company": "演示公司", "title": "演示岗位A",
                   "url": "https://mock.example/j/a", "fit": "high"},
        "mock:2": {"portal": "mock", "company": "演示公司", "title": "演示岗位B",
                   "url": "https://mock.example/j/b", "fit": "high"},
    }}, ensure_ascii=False), encoding="utf-8")
    old_seen = config.SEEN_JOBS_JSON
    config.SEEN_JOBS_JSON = seen
    try:
        state.record("mock", "演示公司", "演示岗位A", "https://mock.example/j/a",
                     "submission_unknown")
        state.record("mock", "演示公司", "演示岗位B", "https://mock.example/j/b", "filled")
        queue = build_queue("seen", None, ["high"], None)
        titles = [e["title"] for e in queue]
        check("unknown excluded from queue", "演示岗位A" not in titles, str(titles))
        check("filled still in queue", "演示岗位B" in titles, str(titles))
    finally:
        config.SEEN_JOBS_JSON = old_seen


def test_confirm_gate_is_fresh_each_time():
    from apply_bot.confirm import ConfirmContext, confirm

    answers = iter(["y", "n"])
    # 每次调用都必须重新给出输入：raw_input 不被缓存
    check("first confirm y", confirm(ConfirmContext(portal="m", job_title="t", company="c",
                                                    url="u", raw_input=next(answers))))
    check("second confirm requires fresh input", not confirm(
        ConfirmContext(portal="m", job_title="t", company="c", url="u", raw_input=next(answers))))
    try:
        confirm(ConfirmContext(portal="m", job_title="t", company="c", url="u",
                               raw_input=next(answers)))
        check("no cached confirmation", False)
    except StopIteration:
        check("no cached confirmation", True)


def test_generic_adapter_submit_still_forbidden():
    from apply_bot.portals import adapter_for_name
    from apply_bot.portals.base import Blocked, JobInfo

    generic = adapter_for_name("generic")
    try:
        generic.submit(None, JobInfo(title="t", company="c", url="https://x.example/apply"))
        check("generic never submits", False)
    except Blocked as exc:
        check("generic never submits", "禁止自动提交" in exc.reason)
    # 受限门户（boss）不允许自动投递适配器
    from apply_bot.job_catalog import DISCOVERY_TO_PORTAL

    check("boss has no auto submit capability", DISCOVERY_TO_PORTAL.get("boss") is None)
    check("nowcoder has no auto submit capability", DISCOVERY_TO_PORTAL.get("nowcoder") is None)


def _run_all() -> int:
    funcs = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    for name, fn in funcs:
        try:
            fn()
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            check(name, False, f"{type(e).__name__}: {e}")
    print(f"\n=== {PASS} passed, {FAIL} failed ===")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(_run_all())
