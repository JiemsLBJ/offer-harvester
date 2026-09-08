// 可独立回归测试的演示状态机，不直接执行存储、网络或定时器。
// store.tsx 负责 React 绑定与定时器；本模块只做状态转换与校验。
// 全部数据为虚构演示内容，仅存于浏览器 localStorage。

import type { DemoJob, DemoProfile as DemoProfileData } from "./data";
import { DEMO_JOB_BY_ID } from "./data";
import type { DemoAppStatus } from "../display";

export const STORAGE_VERSION = 2;

export interface DemoEvent {
  ts: string;
  label: string;
  detail?: string;
}

export interface DemoMaterial {
  id: string;
  version: number;          // 同一申请每次重新生成递增
  baseVersion: number;      // 生成时绑定的基础资料版本
  filename: string;         // 生成时快照的文件身份（随资料姓名变化）
  snapshot: DemoProfile;    // 生成时的资料快照：历史预览不随当前资料漂移
  adjustments: { kind: "reorder" | "polish" | "fact"; text: string }[];
  conditionChecks: ConditionCheck[];
  generatedAt: string;
}

export interface ConditionCheck {
  requirement: string;
  yourFact: string;
  verdict: "pass" | "mismatch" | "unknown";
}

export interface DemoSubmission {
  id: string;               // 提交尝试身份（提交开始即写入）
  state: "attempting" | "submitted" | "unknown";
  attemptedAt: string;
  materialVersion: number;  // 提交绑定的材料版本
  receipt?: string;
  confirmedByUserAt?: string;
  note?: string;
}

export interface DemoApplication {
  id: string;
  jobId: string;
  status: DemoAppStatus;
  preparationId?: string;
  loginCompleted?: boolean;
  missingFacts: string[];
  material?: DemoMaterial;
  form?: {
    id: string;
    materialId: string;
    site: string;
    fieldsFilled: string[];
    issues: string[];
    screenshotAt?: string;
  };
  submission?: DemoSubmission;
  events: DemoEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface DemoPrefs {
  stage: string;
  field: string;
  city: string;
}

export interface DemoProfile extends DemoProfileData {
  weeklyDays?: number;      // 有类型事实：每周可到岗天数（1–7）
  earliestStart?: string;   // 有类型事实：最早到岗时间（YYYY-MM-DD）
  missing: string[];        // 建议补充项；只能随对应事实保存而消除（R05）
}

export interface DemoState {
  storageVersion: number;
  onboarded: boolean;
  prefs: DemoPrefs;
  profile: DemoProfile;
  baseResumeVersion: number;
  favorites: string[];
  applications: Record<string, DemoApplication>;
}

// ---------------------------------------------------------------------------
// 初始化与恢复
// ---------------------------------------------------------------------------

export function createInitialState(): DemoState {
  return {
    storageVersion: STORAGE_VERSION,
    onboarded: false,
    prefs: { stage: "实习", field: "数据分析", city: "上海" },
    profile: {
      ...emptyProfileSource(),
      missing: ["每周可到岗天数", "最早到岗时间"],
    },
    baseResumeVersion: 1,
    favorites: [],
    applications: {},
  };
}

function emptyProfileSource(): Omit<DemoProfileData, never> {
  return {
    name: "李晓阳（演示）",
    email: "demo.user@example.com",
    phone: "138****0000",
    city: "上海",
    education: [{ school: "华东大学", major: "数据科学", degree: "本科在读", years: "2023 – 2027" }],
    projects: [{
      name: "电商销售数据分析（课程项目）",
      role: "独立完成",
      points: "用 Python 清洗 10 万行订单数据；编写 SQL 汇总各品类销售；输出可视化报告与 3 条运营建议。",
    }],
    skills: ["Python（pandas）", "SQL", "Excel", "数据可视化", "报告撰写", "用户调研"],
  };
}

/**
 * 刷新/重开后的恢复：
 * - submitting / attempting：无明确结果 → submission_unknown 并锁定（R01）
 * - conditions / materials / filling → interrupted，作废旧推进回调
 * - continue 时按缺什么补跑，并继续检查登录和网站状态（R07）
 * - 其余状态保持
 */
export function recoverOnLoad(state: DemoState, now: () => string): DemoState {
  const applications: Record<string, DemoApplication> = {};
  for (const [id, app] of Object.entries(state.applications)) {
    let next = { ...app };
    if (app.status === "submitting" || app.submission?.state === "attempting") {
      next = {
        ...next,
        status: "submission_unknown",
        submission: {
          ...(app.submission ?? {
            id: `sub-${id}-${Date.now().toString(36)}`,
            state: "unknown" as const,
            attemptedAt: now(),
            materialVersion: app.material?.version ?? 0,
          }),
          state: "unknown",
        },
        events: [...next.events, {
          ts: now(),
          label: "提交结果未知",
          detail: "提交过程被中断，未收到明确回执；为避免重复投递，再次提交已锁定",
        }],
        updatedAt: now(),
      };
    } else if (app.status === "materials" || app.status === "conditions") {
      next = {
        ...next,
        status: "interrupted",
        preparationId: crypto.randomUUID(),
        events: [...next.events, {
          ts: now(),
          label: "生成过程被中断",
          detail: app.material ? "已生成的材料已保留，可继续完成填写" : "尚未生成简历，可以继续准备",
        }],
        updatedAt: now(),
      };
    } else if (app.status === "filling") {
      next = {
        ...next,
        status: "interrupted",
        preparationId: crypto.randomUUID(),
        events: [...next.events, {
          ts: now(),
          label: "填写过程被中断",
          detail: next.form
            ? "已填写的内容已保留，可检查后继续"
            : "简历已生成，填写尚未完成；继续后会重新进入填写",
        }],
        updatedAt: now(),
      };
    }
    applications[id] = next;
  }
  return { ...state, applications };
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

export interface SubmitCheck {
  ok: boolean;
  reason?: string;
}

export function checkSubmittable(state: DemoState, appId: string): SubmitCheck {
  const app = state.applications[appId];
  if (!app) return { ok: false, reason: "申请不存在" };
  if (app.submission) {
    return { ok: false, reason: "这份申请已有提交记录，不能重复提交" };
  }
  if (app.material && app.material.baseVersion !== state.baseResumeVersion) {
    return { ok: false, reason: "资料已更新，请先重新生成岗位版简历" };
  }
  if (app.status !== "reviewing") {
    return { ok: false, reason: "申请尚未到检查步骤" };
  }
  if (!app.material || !app.form) {
    return { ok: false, reason: "材料或表单尚未准备好" };
  }
  if (!DEMO_JOB_BY_ID.get(app.jobId)?.fillSupported || app.form.materialId !== app.material.id) {
    return { ok: false, reason: "当前材料尚未完成填写，请重新准备后检查" };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------

export type Effect =
  | { kind: "phase"; appId: string; action: Action; delayMs: number };

export type Action =
  | { type: "START_PREPARATION"; jobId: string }
  | { type: "PHASE"; appId: string; phase: "conditions" | "generate" | "filling" | "finish"; preparationId?: string }
  | { type: "FILL_FACT"; jobId: string; field: "weeklyDays" | "earliestStart"; value: string }
  | { type: "COMPLETE_LOGIN"; jobId: string }
  | { type: "CONTINUE"; jobId: string }
  | { type: "REGENERATE"; jobId: string }
  | { type: "SUBMIT"; appId: string; confirmation: SubmitConfirmation }
  | { type: "RESOLVE_SUBMIT"; appId: string; outcome: "submitted" | "unknown"; submissionId?: string }
  | { type: "MARK_VERIFIED"; appId: string; note: string }
  | { type: "TOGGLE_FAVORITE"; jobId: string }
  | { type: "COMPLETE_ONBOARDING"; prefs?: Partial<DemoPrefs>; profile?: Partial<DemoProfile> }
  | { type: "UPDATE_PROFILE"; patch: Partial<DemoProfile> }
  | { type: "SET_PREFS"; patch: Partial<DemoPrefs> };

export interface ApplyResult {
  state: DemoState;
  effects: Effect[];
  error?: string;      // 供 UI 展示的拒绝原因（如重复提交）
}

export interface SubmitConfirmation {
  materialId: string;
  formId: string;
  expiresAt: number;
}

function phaseEffect(app: DemoApplication, phase: "conditions" | "generate" | "filling" | "finish", delayMs: number): Effect {
  return { kind: "phase", appId: app.id, action: { type: "PHASE", appId: app.id, preparationId: app.preparationId, phase }, delayMs };
}

function event(label: string, detail?: string): DemoEvent {
  return { ts: "", label, detail };   // ts 由 applyAction 统一填充
}

function withEvents(app: DemoApplication, add: DemoEvent[], now: () => string): DemoApplication {
  return { ...app, events: [...app.events, ...add.map((e) => ({ ...e, ts: e.ts || now() }))], updatedAt: now() };
}

function setApp(state: DemoState, app: DemoApplication): DemoState {
  return { ...state, applications: { ...state.applications, [app.id]: app } };
}

/** 依据岗位要求与已保存事实生成条件核对结果（R05：差异明确可见）。 */
export function conditionChecksFor(job: DemoJob, profile: DemoProfile): ConditionCheck[] {
  const checks: ConditionCheck[] = [];
  if (job.minWeeklyDays) {
    if (profile.weeklyDays == null) {
      checks.push({ requirement: `每周到岗 ${job.minWeeklyDays} 天以上`, yourFact: "未填写", verdict: "unknown" });
    } else if (profile.weeklyDays >= job.minWeeklyDays) {
      checks.push({ requirement: `每周到岗 ${job.minWeeklyDays} 天以上`, yourFact: `每周 ${profile.weeklyDays} 天`, verdict: "pass" });
    } else {
      checks.push({
        requirement: `每周到岗 ${job.minWeeklyDays} 天以上`,
        yourFact: `每周 ${profile.weeklyDays} 天`,
        verdict: "mismatch",
      });
    }
  }
  return checks;
}

function buildMaterial(job: DemoJob, state: DemoState, now: () => string): DemoMaterial {
  const snapshot: DemoProfile = JSON.parse(JSON.stringify(state.profile));
  snapshot.skills = snapshot.skills.slice(0, 4);
  const displayName = snapshot.name.replace(/（演示）/g, "").trim() || "候选人";
  return {
    id: crypto.randomUUID(),
    version: (state.applications[`app-${job.id}`]?.material?.version ?? 0) + 1,
    baseVersion: state.baseResumeVersion,
    filename: `${displayName}-${job.company}-${job.title}.pdf`,
    snapshot,
    adjustments: [
      { kind: "reorder", text: "岗位版优先展示项目经历，再展示教育经历，便于核对相关实践。" },
      { kind: "polish", text: "保留已确认的项目描述、数字和机构信息，本次不新增或改写事实。" },
      { kind: "fact", text: `技能清单保留资料中的前 4 项（${snapshot.skills.slice(0, 4).join("、")}）；未新增任何事实。` },
    ],
    conditionChecks: conditionChecksFor(job, state.profile),
    generatedAt: now(),
  };
}

export function applyAction(state: DemoState, action: Action, now: () => string): ApplyResult {
  switch (action.type) {
    case "START_PREPARATION": {
      const job = DEMO_JOB_BY_ID.get(action.jobId);
      if (!job) return { state, effects: [], error: "岗位不存在" };
      const existing = Object.values(state.applications).find((a) => a.jobId === action.jobId);
      if (existing) return { state, effects: [], error: undefined }; // 幂等：回到现有申请
      const appId = `app-${action.jobId}`;
      const manual = !job.fillSupported;
      const app: DemoApplication = {
        id: appId,
        jobId: action.jobId,
        status: "conditions",
        preparationId: crypto.randomUUID(),
        missingFacts: job.scenario === "missing" ? missingFactsFor(job, state.profile) : [],
        events: [event(manual
          ? "开始准备简历（这家公司在官网自行申请）"
          : "开始准备申请", manual
          ? "范围：只生成岗位版简历，不上传、不填写；申请需要你在官网完成"
          : "范围：准备简历并上传到招聘网站填写申请；提交前会停下来等你检查")],
        createdAt: now(),
        updatedAt: now(),
      };
      state = setApp(state, app);
      const effects = [phaseEffect(app, "conditions", 1500), phaseEffect(app, "generate", 3200)];
      return { state, effects };
    }

    case "PHASE": {
      const app = state.applications[action.appId];
      if (!app) return { state, effects: [] };
      const job = DEMO_JOB_BY_ID.get(app.jobId);
      if (!job) return { state, effects: [] };
      if (app.submission || (action.preparationId && action.preparationId !== app.preparationId)) return { state, effects: [] };
      // 阶段推进只在仍处于前置状态时生效（用户刷新/回退不重复推进）
      switch (action.phase) {
        case "conditions": {
          if (app.status !== "conditions") return { state, effects: [] };
          const updated = withEvents(app, [event("正在整理岗位要求", "读取岗位的工作内容与任职要求")], now);
          return { state: setApp(state, updated), effects: [] };
        }
        case "generate": {
          if (app.status !== "conditions" && app.status !== "materials") return { state, effects: [] };
          const material = buildMaterial(job, state, now);
          if (!job.fillSupported) {
            const updated = withEvents(
              { ...app, status: "manual_only", material },
              [event("简历已生成", `文件名：${material.filename}；请在公司官网自行完成申请`)],
              now,
            );
            return { state: setApp(state, updated), effects: [] };
          }
          const missingFacts = job.scenario === "missing" ? missingFactsFor(job, state.profile) : [];
          if (missingFacts.length > 0) {
            const updated = withEvents(
              { ...app, status: "missing_facts", missingFacts },
              [event("需要补充资料", `${missingFacts.join("、")}，填写后才能继续`)],
              now,
            );
            return { state: setApp(state, updated), effects: [] };
          }
          const updated = withEvents(
            { ...app, status: "materials", material, form: undefined, missingFacts: [] },
            [event("正在生成简历", "基于你确认过的资料生成岗位版简历")],
            now,
          );
          return { state: setApp(state, updated), effects: [phaseEffect(updated, "filling", 2400)] };
        }
        case "filling": {
          if (app.status !== "materials" && app.status !== "filling") return { state, effects: [] };
          if (!job.fillSupported || !app.material || app.material.baseVersion !== state.baseResumeVersion) return { state, effects: [] };
          const updated = withEvents(
            {
              ...app,
              status: "filling",
              form: {
                id: crypto.randomUUID(),
                materialId: app.material.id,
                site: `${job.company} 招聘网站`,
                fieldsFilled: ["姓名", "手机号", "邮箱", "教育经历", "项目经历", ...conditionValueFields(app)],
                issues: conditionIssues(app),
                screenshotAt: now(),
              },
            },
            [event("正在填写申请", `上传 ${app.material?.filename ?? "定向简历"} 并填写已确认字段`)],
            now,
          );
          return { state: setApp(state, updated), effects: [phaseEffect(updated, "finish", 2000)] };
        }
        case "finish": {
          if (app.status !== "filling") return { state, effects: [] };
          if (!app.material || !app.form || app.form.materialId !== app.material.id || app.material.baseVersion !== state.baseResumeVersion || !job.fillSupported) return { state, effects: [] };
          if (job.scenario === "login" && !app.loginCompleted) {
            const updated = withEvents(
              { ...app, status: "login_required" },
              [event("需要你完成登录", "招聘网站在填写前要求登录（扫码/验证由你完成）")],
              now,
            );
            return { state: setApp(state, updated), effects: [] };
          }
          if (job.scenario === "site_down") {
            const updated = withEvents(
              { ...app, status: "site_unavailable" },
              [event("招聘网站暂时没有响应", "简历与已填内容已保留，稍后可继续")],
              now,
            );
            return { state: setApp(state, updated), effects: [] };
          }
          const updated = withEvents(
            { ...app, status: "reviewing" },
            [event("填写完成，等你检查", "已保留填写后的申请页面；提交前会再和你确认一次")],
            now,
          );
          return { state: setApp(state, updated), effects: [] };
        }
      }
      return { state, effects: [] };
    }

    case "FILL_FACT": {
      const job = DEMO_JOB_BY_ID.get(action.jobId);
      if (!job) return { state, effects: [], error: "岗位不存在" };
      const appId = `app-${action.jobId}`;
      const app = state.applications[appId];
      if (!app) return { state, effects: [], error: "申请不存在" };
      const value = action.value.trim();
      if (app.submission) return { state, effects: [], error: "这份申请已有提交记录，材料不再变更" };
      if (action.field === "weeklyDays") {
        const days = Number(value);
        if (!Number.isInteger(days) || days < 1 || days > 7) {
          return { state, effects: [], error: "每周可到岗天数需要是 1–7 的整数" };
        }
        state = {
          ...state,
          profile: { ...state.profile, weeklyDays: days, missing: state.profile.missing.filter((f) => f !== "每周可到岗天数") },
          baseResumeVersion: state.baseResumeVersion + 1, // 事实变化 → 基础资料版本递增（R02/R05）
        };
      } else {
        if (!isValidDate(value)) {
          return { state, effects: [], error: "到岗时间格式应为 YYYY-MM-DD" };
        }
        state = {
          ...state,
          profile: { ...state.profile, earliestStart: value, missing: state.profile.missing.filter((f) => f !== "最早到岗时间") },
          baseResumeVersion: state.baseResumeVersion + 1,
        };
      }
      state = invalidateStaleApps(state);
      const factLabel = action.field === "weeklyDays"
        ? `已补充：每周可到岗天数（每周 ${state.profile.weeklyDays} 天）`
        : `已补充：最早到岗时间（${state.profile.earliestStart}）`;
      const updated = withEvents(
        { ...state.applications[appId], status: "conditions", preparationId: crypto.randomUUID(), missingFacts: [], form: undefined },
        [event(factLabel, "资料已更新（新版本），正在重新生成岗位版简历")],
        now,
      );
      state = setApp(state, updated);
      const effects = [phaseEffect(updated, "generate", 500)];
      return { state, effects };
    }

    case "COMPLETE_LOGIN": {
      const appId = `app-${action.jobId}`;
      const app = state.applications[appId];
      if (!app || app.status !== "login_required") return { state, effects: [] };
      const updated = withEvents(
        { ...app, status: "filling", loginCompleted: true },
        [event("登录完成，继续填写", "你完成了招聘网站登录")],
        now,
      );
      state = setApp(state, updated);
      return {
        state,
        effects: [phaseEffect(updated, "filling", 500)],
      };
    }

    case "CONTINUE": {
      const appId = `app-${action.jobId}`;
      const app = state.applications[appId];
      if (!app) return { state, effects: [], error: "申请不存在" };
      const job = DEMO_JOB_BY_ID.get(action.jobId)!;
      // 已有提交尝试的申请不能通过“继续”回到可提交状态（R01）
      if (app.submission) {
        return { state, effects: [], error: "这份申请已有提交记录，不能回到可提交状态" };
      }
      if (job.scenario === "site_down" && app.status === "site_unavailable") {
        // 演示里网站持续不可用：保持状态并说明
        const updated = withEvents(app, [event("尝试继续，但网站仍无响应", "简历与已填内容保持不变；稍后可再试")], now);
        return { state: setApp(state, updated), effects: [] };
      }
      if (app.status === "login_required") return { state, effects: [], error: "请先完成招聘网站登录" };
      if (!["interrupted", "conditions"].includes(app.status)) return { state, effects: [] };
      // 按缺什么补跑对应阶段，恢复也必须经过登录、站点及版本检查。
      if (!app.material) {
        const updated = withEvents({ ...app, status: "conditions", preparationId: crypto.randomUUID() }, [event("继续准备", "从确认条件重新开始")], now);
        state = setApp(state, updated);
        return {
          state,
          effects: [phaseEffect(updated, "generate", 1500)],
        };
      }
      // 资料过期时不能直接回到可提交；需要先重新生成（REGENERATE）
      if (app.material.baseVersion !== state.baseResumeVersion) {
        return { state, effects: [], error: "资料已更新，请先重新生成岗位版简历" };
      }
      if (!job.fillSupported) return { state: setApp(state, { ...app, status: "manual_only" }), effects: [] };
      const updated = withEvents({ ...app, status: "materials", preparationId: crypto.randomUUID(), form: undefined }, [event("继续填写", "使用已保存的材料重新完成填写与检查")], now);
      return { state: setApp(state, updated), effects: [phaseEffect(updated, "filling", 500)] };
    }

    case "REGENERATE": {
      const appId = `app-${action.jobId}`;
      const app = state.applications[appId];
      if (!app) return { state, effects: [], error: "申请不存在" };
      if (app.submission) {
        return { state, effects: [], error: "这份申请已有提交记录，材料不再变更" };
      }
      const job = DEMO_JOB_BY_ID.get(action.jobId)!;
      const material = buildMaterial(job, state, now);
      const updated = withEvents(
        { ...app, material, preparationId: crypto.randomUUID(), form: undefined, missingFacts: job.scenario === "missing" ? missingFactsFor(job, state.profile) : [], status: !job.fillSupported ? "manual_only" : "materials" },
        [event("岗位版简历已重新生成", `依据基础资料 v${state.baseResumeVersion}；文件名：${material.filename}`)],
        now,
      );
      if (updated.missingFacts.length && job.fillSupported) updated.status = "missing_facts";
      return { state: setApp(state, updated), effects: updated.status === "materials" ? [phaseEffect(updated, "filling", 500)] : [] };
    }

    case "SUBMIT": {
      const check = checkSubmittable(state, action.appId);
      if (!check.ok) return { state, effects: [], error: check.reason };
      const app = state.applications[action.appId]!;
      if (!action.confirmation || action.confirmation.expiresAt <= Date.now() || action.confirmation.materialId !== app.material!.id || action.confirmation.formId !== app.form!.id) {
        return { state, effects: [], error: "材料、表单或确认已更新，请重新检查这份申请" };
      }
      // 提交开始即落尝试身份与绑定版本（R01：刷新后可判未知，不可重来）
      const submission: DemoSubmission = {
        id: `sub-${action.appId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        state: "attempting",
        attemptedAt: now(),
        materialVersion: app.material!.version,
      };
      const updated = withEvents(
        { ...app, status: "submitting", submission },
        [event("正在提交", `已按你针对这份申请（材料 v${submission.materialVersion}）的确认执行提交`)],
        now,
      );
      state = setApp(state, updated);
      return { state, effects: [{ kind: "phase", appId: app.id, delayMs: 1800, action: { type: "RESOLVE_SUBMIT", appId: app.id, submissionId: submission.id, outcome: DEMO_JOB_BY_ID.get(app.jobId)?.scenario === "unknown_result" ? "unknown" : "submitted" } }] };
    }

    case "RESOLVE_SUBMIT": {
      const app = state.applications[action.appId];
      if (!app?.submission) return { state, effects: [], error: "没有进行中的提交" };
      if (action.submissionId && action.submissionId !== app.submission.id) return { state, effects: [], error: "提交尝试已变更" };
      if (app.submission.state !== "attempting") {
        return { state, effects: [], error: "提交已有结果，不能重复处理" };
      }
      if (action.outcome === "unknown") {
        const updated = withEvents(
          { ...app, status: "submission_unknown", submission: { ...app.submission, state: "unknown" } },
          [event("提交动作已完成，但未收到明确回执", "为避免重复投递，自动重试已暂停；请到招聘网站核实")],
          now,
        );
        return { state: setApp(state, updated), effects: [] };
      }
      const receipt = "演示回执：系统提示「投递成功」";
      const updated = withEvents(
        { ...app, status: "submitted", submission: { ...app.submission, state: "submitted", receipt } },
        [event("申请已提交", `收到招聘网站回执（${receipt}）`)],
        now,
      );
      return { state: setApp(state, updated), effects: [] };
    }

    case "MARK_VERIFIED": {
      const app = state.applications[action.appId];
      if (!app || app.status !== "submission_unknown" || !action.note.trim()) {
        return { state, effects: [], error: "只有结果待核实的申请可以人工核实" };
      }
      const updated = withEvents(
        {
          ...app,
          status: "user_confirmed",
          submission: {
            ...app.submission!,
            state: "submitted",
            confirmedByUserAt: now(),
            note: action.note,
            receipt: app.submission?.receipt ?? "由你确认（人工核实）",
          },
        },
        [event("已由你确认投递成功", action.note || "你在招聘网站核实了提交结果")],
        now,
      );
      return { state: setApp(state, updated), effects: [] };
    }

    case "TOGGLE_FAVORITE": {
      const favorites = state.favorites.includes(action.jobId)
        ? state.favorites.filter((id) => id !== action.jobId)
        : [...state.favorites, action.jobId];
      return { state: { ...state, favorites }, effects: [] };
    }

    case "COMPLETE_ONBOARDING": {
      return {
        state: {
          ...state,
          onboarded: true,
          prefs: { ...state.prefs, ...(action.prefs ?? {}) },
        },
        effects: [],
      };
    }

    case "UPDATE_PROFILE": {
      if (action.patch.weeklyDays !== undefined) {
        const days = action.patch.weeklyDays;
        if (!Number.isInteger(days) || days < 1 || days > 7) {
          return { state, effects: [], error: "每周可到岗天数需要是 1–7 的整数" };
        }
      }
      if (action.patch.earliestStart !== undefined && !isValidDate(action.patch.earliestStart)) {
        return { state, effects: [], error: "到岗时间格式应为 YYYY-MM-DD" };
      }
      const before = JSON.stringify(profileFacts(state.profile));
      const merged: DemoProfile = { ...state.profile, ...action.patch };
      // missing 只随对应事实保存成功而消除，不允许 patch 直接删除（R05）
      let missing = state.profile.missing;
      if (merged.weeklyDays != null) missing = missing.filter((f) => f !== "每周可到岗天数");
      if (merged.earliestStart) missing = missing.filter((f) => f !== "最早到岗时间");
      merged.missing = missing;
      const after = JSON.stringify(profileFacts(merged));
      if (before === after) return { state, effects: [] };
      state = { ...state, profile: merged, baseResumeVersion: state.baseResumeVersion + 1 };
      state = invalidateStaleApps(state);
      return { state, effects: [] };
    }

    case "SET_PREFS": {
      return { state: { ...state, prefs: { ...state.prefs, ...action.patch } }, effects: [] };
    }
  }
}

function conditionValueFields(app: DemoApplication): string[] {
  const fields: string[] = [];
  if (app.material) {
    if (app.material.snapshot.weeklyDays != null) fields.push("每周可到岗天数");
    if (app.material.snapshot.earliestStart) fields.push("最早到岗时间");
  }
  return fields;
}

function conditionIssues(app: DemoApplication): string[] {
  const issues: string[] = [];
  const checks = app.material?.conditionChecks ?? [];
  for (const check of checks) {
    if (check.verdict === "mismatch") {
      issues.push(`条件不一致：岗位要求${check.requirement}，你的资料是${check.yourFact}（会如实提交，不做隐瞒）`);
    } else if (check.verdict === "unknown") {
      issues.push(`条件待确认：${check.requirement}，你的资料尚未填写`);
    }
  }
  return issues;
}

function missingFactsFor(job: DemoJob, profile: DemoProfile): string[] {
  const missing: string[] = [];
  if (job.minWeeklyDays && profile.weeklyDays == null) missing.push("每周可到岗天数");
  return missing;
}

function profileFacts(profile: DemoProfile): Record<string, unknown> {
  // 参与版本比较的事实字段
  const { name, email, phone, city, education, projects, skills, weeklyDays, earliestStart } = profile;
  return { name, email, phone, city, education, projects, skills, weeklyDays, earliestStart };
}

/** 资料版本变化后：未提交申请的审核失效由 material.baseVersion 对比体现（UI 阻止提交）；已投递保留历史快照。 */
function invalidateStaleApps(state: DemoState): DemoState {
  return { ...state, applications: Object.fromEntries(Object.entries(state.applications).map(([id, app]) => [id,
    !app.submission && app.material && app.material.baseVersion !== state.baseResumeVersion
      ? { ...app, status: "interrupted", form: undefined, preparationId: crypto.randomUUID() }
      : app,
  ])) };
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}
