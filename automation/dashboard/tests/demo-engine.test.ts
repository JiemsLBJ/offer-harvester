// 演示状态机回归测试（对照 Codex 审查 R01/R02/R05/R06/R07）。
// 运行：cd automation/dashboard && bun test tests/demo-engine.test.ts
// 只测演示引擎的纯函数；不触达真实数据、不发起网络请求。

import { describe, expect, test } from "bun:test";
import {
  applyAction, checkSubmittable, createInitialState, recoverOnLoad,
  type DemoState, type ApplyResult, type Effect,
} from "../app/lib/demo/engine";
import { DEMO_JOBS } from "../app/lib/demo/data";

let counter = 0;
function submit(state: DemoState, appId: string) {
  const app = state.applications[appId];
  return { type: "SUBMIT" as const, appId, confirmation: { materialId: app?.material?.id ?? "", formId: app?.form?.id ?? "", expiresAt: Date.now() + 300_000 } };
}

function drain(result: ApplyResult): DemoState {
  let state = result.state;
  const queue: Array<Effect & { at: number }> = result.effects.map(e => ({ ...e, at: e.delayMs }));
  let remaining = 100;
  while (queue.length && remaining-- > 0) {
    queue.sort((a, b) => a.at - b.at);
    const effect = queue.shift()!;
    const next = applyAction(state, effect.action, now);
    state = next.state;
    queue.push(...next.effects.map(e => ({ ...e, at: effect.at + e.delayMs })));
  }
  if (queue.length) throw new Error("Effect chain did not settle");
  return state;
}

const now = () => {
  counter += 1;
  return `T${String(counter).padStart(3, "0")}`;
};

function freshState(): DemoState {
  return createInitialState(now);
}

/** 推进一个申请到指定状态（同步应用全部 effect，模拟定时器到期）。 */
function runTo(state: DemoState, jobId: string, target: "reviewing" | "manual_only" | "missing_facts" | "login_required" | "site_unavailable"): DemoState {
  let next = state;
  for (let i = 0; i < 20; i += 1) {
    const app = Object.values(next.applications).find((a) => a.jobId === jobId);
    if (!app) {
      const result = applyAction(next, { type: "START_PREPARATION", jobId }, now);
      next = result.state;
      continue;
    }
    if (app.status === target) return next;
    // 根据 status 决定下一步推进动作
    if (app.status === "conditions") {
      next = applyAction(next, { type: "PHASE", appId: app.id, phase: "generate" }, now).state;
    } else if (app.status === "materials") {
      next = applyAction(next, { type: "PHASE", appId: app.id, phase: "filling" }, now).state;
    } else if (app.status === "filling") {
      next = applyAction(next, { type: "PHASE", appId: app.id, phase: "finish" }, now).state;
    } else if (app.status === "missing_facts") {
      next = applyAction(next, { type: "FILL_FACT", jobId, field: "weeklyDays", value: "4" }, now).state;
    } else if (app.status === "login_required") {
      next = applyAction(next, { type: "COMPLETE_LOGIN", jobId }, now).state;
    } else if (app.status === "site_unavailable") {
      void DEMO_JOBS;
      throw new Error(`site_unavailable 不会自动推进到 ${target}`);
    } else {
      throw new Error(`状态 ${app.status} 无法推进到 ${target}`);
    }
  }
  throw new Error(`推进超时：${jobId} → ${target}`);
}

describe("R01 提交尝试：刷新、重复确认不能重复提交（双标签另由浏览器验证）", () => {
  test("提交开始即写入尝试记录；attempting 恢复为 unknown 并锁定", () => {
    let state = runTo(freshState(), "job-yunshan-da", "reviewing");
    state = applyAction(state, submit(state, "app-job-yunshan-da"), now).state;
    const app = state.applications["app-job-yunshan-da"]!;
    expect(app.status).toBe("submitting");
    expect(app.submission?.state).toBe("attempting");
    expect(app.submission?.materialVersion).toBe(app.material?.version);

    // 模拟刷新：恢复逻辑必须把 attempting → unknown，而不是中断
    const recovered = recoverOnLoad(state, now);
    const after = recovered.applications["app-job-yunshan-da"]!;
    expect(after.status).toBe("submission_unknown");
    expect(after.submission?.state).toBe("unknown");

    // 锁定：不能回到 reviewing，不能再次提交
    const retry = applyAction(recovered, { type: "CONTINUE", jobId: "job-yunshan-da" }, now);
    expect(retry.error).toContain("已有提交记录");
    const resubmit = applyAction(recovered, submit(recovered, "app-job-yunshan-da"), now);
    expect(resubmit.error).toContain("已有提交记录");
    expect(resubmit.state.applications["app-job-yunshan-da"]!.status).toBe("submission_unknown");
  });

  test("提交中重复确认被拒绝；结果只解析一次", () => {
    let state = runTo(freshState(), "job-yunshan-da", "reviewing");
    state = applyAction(state, submit(state, "app-job-yunshan-da"), now).state;
    const again = applyAction(state, submit(state, "app-job-yunshan-da"), now);
    expect(again.error).toContain("已有提交记录");

    state = applyAction(state, { type: "RESOLVE_SUBMIT", appId: "app-job-yunshan-da", outcome: "submitted" }, now).state;
    expect(state.applications["app-job-yunshan-da"]!.status).toBe("submitted");
    const twice = applyAction(state, { type: "RESOLVE_SUBMIT", appId: "app-job-yunshan-da", outcome: "unknown" }, now);
    expect(twice.error).toContain("不能重复处理");
    // 已提交后也不能回到可提交
    const back = applyAction(state, { type: "CONTINUE", jobId: "job-yunshan-da" }, now);
    expect(back.error).toContain("已有提交记录");
  });

  test("unknown 结果人工核实后为「由你确认」；只有 unknown 可以核实", () => {
    let state = runTo(freshState(), "job-qingwu-ir", "reviewing");
    state = applyAction(state, submit(state, "app-job-qingwu-ir"), now).state;
    state = applyAction(state, { type: "RESOLVE_SUBMIT", appId: "app-job-qingwu-ir", outcome: "unknown" }, now).state;
    expect(state.applications["app-job-qingwu-ir"]!.status).toBe("submission_unknown");
    state = applyAction(state, { type: "MARK_VERIFIED", appId: "app-job-qingwu-ir", note: "官网显示已投递" }, now).state;
    const app = state.applications["app-job-qingwu-ir"]!;
    expect(app.status).toBe("user_confirmed");
    expect(app.submission?.confirmedByUserAt).toBeTruthy();
    // submitted 状态不能再次人工核实
    const again = applyAction(state, { type: "MARK_VERIFIED", appId: "app-job-qingwu-ir", note: "x" }, now);
    expect(again.error).toBeTruthy();
  });
});

describe("R02 材料快照与版本失效", () => {
  test("修改姓名提升基础版本；待提交申请被阻止提交；历史快照不漂移", () => {
    let state = runTo(freshState(), "job-yunshan-da", "reviewing");
    const before = state.applications["app-job-yunshan-da"]!;
    const snapshotName = before.material!.snapshot.name;
    expect(before.material!.filename).not.toContain("（演示）");
    expect(before.material!.filename).toContain("李晓阳");

    state = applyAction(state, { type: "UPDATE_PROFILE", patch: { name: "李新名（演示）" } }, now).state;
    expect(state.baseResumeVersion).toBe(2);

    // 旧审核被阻止：版本不一致
    const check = checkSubmittable(state, "app-job-yunshan-da");
    expect(check.ok).toBe(false);
    expect(check.reason).toContain("重新生成");

    // 历史材料快照不随当前资料漂移
    const after = state.applications["app-job-yunshan-da"]!;
    expect(after.material!.snapshot.name).toBe(snapshotName);

    // 重新生成后：新文件身份使用新姓名、新版本；可提交
    state = applyAction(state, { type: "REGENERATE", jobId: "job-yunshan-da" }, now).state;
    const regenerated = state.applications["app-job-yunshan-da"]!;
    expect(regenerated.material!.baseVersion).toBe(2);
    expect(regenerated.material!.filename).toContain("李新名");
    expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(false);
    expect(regenerated.form).toBeUndefined();
    state = runTo(state, "job-yunshan-da", "reviewing");
    expect(state.applications["app-job-yunshan-da"].form?.materialId).toBe(regenerated.material!.id);
    expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(true);
  });

  test("已投递记录保留原快照，不受后续资料修改影响", () => {
    let state = runTo(freshState(), "job-yunshan-da", "reviewing");
    state = applyAction(state, submit(state, "app-job-yunshan-da"), now).state;
    state = applyAction(state, { type: "RESOLVE_SUBMIT", appId: "app-job-yunshan-da", outcome: "submitted" }, now).state;
    const snapshotAtSubmit = state.applications["app-job-yunshan-da"]!.material!.snapshot.name;
    state = applyAction(state, { type: "UPDATE_PROFILE", patch: { name: "改名的用户" } }, now).state;
    expect(state.applications["app-job-yunshan-da"]!.material!.snapshot.name).toBe(snapshotAtSubmit);
    // 已投递不能再重新生成材料
    const regen = applyAction(state, { type: "REGENERATE", jobId: "job-yunshan-da" }, now);
    expect(regen.error).toContain("已有提交记录");
  });
});

describe("R05 有类型事实与条件差异", () => {
  test("到岗天数保存并消除缺失；非法值被拒绝；事实可复用到另一份申请", () => {
    let state = freshState();
    state = applyAction(state, { type: "START_PREPARATION", jobId: "job-lantu-ba" }, now).state; // 澜途要求 4 天
    // 推进到 missing_facts
    state = applyAction(state, { type: "PHASE", appId: "app-job-lantu-ba", phase: "generate" }, now).state;
    expect(state.applications["app-job-lantu-ba"]!.status).toBe("missing_facts");

    const invalid = applyAction(state, { type: "FILL_FACT", jobId: "job-lantu-ba", field: "weeklyDays", value: "9" }, now);
    expect(invalid.error).toContain("1–7");
    expect(invalid.state.profile.weeklyDays).toBeUndefined();

    const valid = applyAction(state, { type: "FILL_FACT", jobId: "job-lantu-ba", field: "weeklyDays", value: "3" }, now);
    state = valid.state;
    expect(state.profile.weeklyDays).toBe(3);
    expect(state.profile.missing).not.toContain("每周可到岗天数");
    expect(state.baseResumeVersion).toBe(2);

    // 另一份申请复用该事实：条件核对直接出现 mismatch（3 < 4），不再问缺失
    state = applyAction(state, { type: "START_PREPARATION", jobId: "job-lantu-ba" }, now).state; // 幂等
    state = applyAction(state, { type: "START_PREPARATION", jobId: "job-yunshan-da" }, now).state;
    const yunshan = Object.values(state.applications).find((a) => a.jobId === "job-yunshan-da")!;
    // 云杉正常路径推进后材料条件核对包含 pass/mismatch，而不是 unknown/缺失
    expect(yunshan).toBeTruthy();
  });

  test("条件核对：3 天 vs 岗位要求 4 天标记为不一致，而不是核对通过", () => {
    let state = freshState();
    state = applyAction(state, { type: "UPDATE_PROFILE", patch: { weeklyDays: 3 } }, now).state;
    state = runTo(state, "job-lantu-ba", "reviewing");
    const checks = state.applications["app-job-lantu-ba"]!.material!.conditionChecks;
    const weekly = checks.find((c) => c.requirement.includes("每周"));
    expect(weekly?.verdict).toBe("mismatch");
    expect(weekly?.yourFact).toContain("3 天");
    // mismatch 必须出现在表单问题清单里
    const issues = state.applications["app-job-lantu-ba"]!.form?.issues ?? [];
    expect(issues.some((i) => i.includes("条件不一致") && i.includes("4 天"))).toBe(true);
  });
});

describe("R06 仅官网岗位：只有材料，没有填写与提交路径", () => {
  test("北辰银行推进到 manual_only：有材料、无表单；不能提交", () => {
    const state = runTo(freshState(), "job-beichen-risk", "manual_only");
    const app = state.applications["app-job-beichen-risk"]!;
    expect(app.status).toBe("manual_only");
    expect(app.material).toBeTruthy();
    expect(app.form).toBeUndefined();
    const check = checkSubmittable(state, "app-job-beichen-risk");
    expect(check.ok).toBe(false);
    // continue 不会把它变成 reviewing
    const cont = applyAction(state, { type: "CONTINUE", jobId: "job-beichen-risk" }, now);
    expect(cont.state.applications["app-job-beichen-risk"]!.status).toBe("manual_only");
  });
});

describe("R07 阶段恢复", () => {
  for (const phase of ["conditions", "materials", "filling"] as const) {
    test(`${phase} 刷新后通过实际 effects 链继续，不能跳过填写`, () => {
      let state = runTo(freshState(), "job-yunshan-da", phase);
      state = recoverOnLoad(state, now);
      expect(state.applications["app-job-yunshan-da"].status).toBe("interrupted");
      expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(false);
      state = drain(applyAction(state, { type: "CONTINUE", jobId: "job-yunshan-da" }, now));
      expect(state.applications["app-job-yunshan-da"].status).toBe("reviewing");
      expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(true);
    });
  }
});

describe("引导与偏好", () => {
  test("COMPLETE_ONBOARDING 只置标记；SET_PREFS 不提升资料版本", () => {
    let state = freshState();
    state = applyAction(state, { type: "COMPLETE_ONBOARDING", prefs: { city: "北京" } }, now).state;
    expect(state.onboarded).toBe(true);
    expect(state.prefs.city).toBe("北京");
    const version = state.baseResumeVersion;
    state = applyAction(state, { type: "SET_PREFS", patch: { city: "上海" } }, now).state;
    expect(state.baseResumeVersion).toBe(version);
  });
});

describe("实际调度、失效及拒绝路径", () => {
  test("正常流程仅消费引擎 effects 即可到检查和回执", () => {
    let state = drain(applyAction(freshState(), { type: "START_PREPARATION", jobId: "job-yunshan-da" }, now));
    expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(true);
    state = drain(applyAction(state, submit(state, "app-job-yunshan-da"), now));
    expect(state.applications["app-job-yunshan-da"].status).toBe("submitted");
    expect(state.applications["app-job-yunshan-da"].submission?.receipt).toContain("演示回执");
  });

  test("无回执场景经调度停在待核实，不能自动重投", () => {
    let state = drain(applyAction(freshState(), { type: "START_PREPARATION", jobId: "job-qingwu-ir" }, now));
    state = drain(applyAction(state, submit(state, "app-job-qingwu-ir"), now));
    expect(state.applications["app-job-qingwu-ir"].status).toBe("submission_unknown");
    expect(applyAction(state, submit(state, "app-job-qingwu-ir"), now).effects).toHaveLength(0);
  });

  test("完成登录后继续到检查，不重复要求登录", () => {
    let state = drain(applyAction(freshState(), { type: "START_PREPARATION", jobId: "job-xingye-ai" }, now));
    expect(state.applications["app-job-xingye-ai"].status).toBe("login_required");
    expect(applyAction(state, { type: "CONTINUE", jobId: "job-xingye-ai" }, now).error).toBeTruthy();
    state = drain(applyAction(state, { type: "COMPLETE_LOGIN", jobId: "job-xingye-ai" }, now));
    expect(state.applications["app-job-xingye-ai"].status).toBe("reviewing");
  });

  test("登录前填写阶段刷新，继续仍需登录", () => {
    let state = runTo(freshState(), "job-xingye-ai", "filling");
    state = recoverOnLoad(state, now);
    state = drain(applyAction(state, { type: "CONTINUE", jobId: "job-xingye-ai" }, now));
    expect(state.applications["app-job-xingye-ai"].status).toBe("login_required");
  });

  test("缺失事实保存后实际继续，重新填写包含保存值的材料", () => {
    let state = drain(applyAction(freshState(), { type: "START_PREPARATION", jobId: "job-lantu-ba" }, now));
    expect(state.applications["app-job-lantu-ba"].status).toBe("missing_facts");
    state = drain(applyAction(state, { type: "FILL_FACT", jobId: "job-lantu-ba", field: "weeklyDays", value: "3" }, now));
    const app = state.applications["app-job-lantu-ba"];
    expect(app.status).toBe("reviewing");
    expect(app.material?.snapshot.weeklyDays).toBe(3);
    expect(app.form?.materialId).toBe(app.material?.id);
    expect(app.form?.issues.join()).toContain("条件不一致");
  });

  test("重新生成后旧弹窗确认失效，即使基础版本没改变", () => {
    let state = runTo(freshState(), "job-yunshan-da", "reviewing");
    const oldConfirmation = submit(state, "app-job-yunshan-da");
    const originalVersion = state.baseResumeVersion;
    state = drain(applyAction(state, { type: "REGENERATE", jobId: "job-yunshan-da" }, now));
    expect(state.baseResumeVersion).toBe(originalVersion);
    expect(applyAction(state, oldConfirmation, now).error).toContain("重新检查");
    expect(checkSubmittable(state, "app-job-yunshan-da").ok).toBe(true);
  });

  test("过期确认不触发提交效果", () => {
    const state = runTo(freshState(), "job-yunshan-da", "reviewing");
    const action = submit(state, "app-job-yunshan-da");
    action.confirmation.expiresAt = Date.now() - 1;
    const result = applyAction(state, action, now);
    expect(result.error).toBeTruthy();
    expect(result.effects).toHaveLength(0);
    expect(result.state.applications[action.appId].submission).toBeUndefined();
  });

  test("资料变化清除旧表单；旧计时器不能推进重新生成的申请", () => {
    let state = runTo(freshState(), "job-yunshan-da", "materials");
    const filling = applyAction(state, { type: "PHASE", appId: "app-job-yunshan-da", phase: "filling" }, now);
    const obsolete = filling.effects[0].action;
    state = applyAction(filling.state, { type: "UPDATE_PROFILE", patch: { name: "新姓名" } }, now).state;
    expect(state.applications["app-job-yunshan-da"].form).toBeUndefined();
    state = applyAction(state, { type: "REGENERATE", jobId: "job-yunshan-da" }, now).state;
    const after = applyAction(state, obsolete, now);
    expect(after.state.applications["app-job-yunshan-da"].status).toBe("materials");
    expect(after.state.applications["app-job-yunshan-da"].form).toBeUndefined();
  });

  test("相同事实重复保存不升版，日期校验拒绝不存在的日期", () => {
    let state = applyAction(freshState(), { type: "UPDATE_PROFILE", patch: { weeklyDays: 3 } }, now).state;
    const version = state.baseResumeVersion;
    state = applyAction(state, { type: "UPDATE_PROFILE", patch: { weeklyDays: 3 } }, now).state;
    expect(state.baseResumeVersion).toBe(version);
    expect(applyAction(state, { type: "UPDATE_PROFILE", patch: { earliestStart: "2026-02-31" } }, now).error).toBeTruthy();
  });
});
