"use client";

// 展示映射层（提示 §五）：把内部状态翻译成普通用户能理解的一句话状态、
// 下一步动作与阻塞原因。后端真实状态保留在数据里，这里只做集中转换。
// D2 会把同样的映射下沉到服务端 ApplicationViewModel。

export type DemoAppStatus =
  | "conditions"        // 确认条件（步骤 1）
  | "missing_facts"     // 需要补充必要事实
  | "materials"         // 正在生成简历（瞬时）
  | "filling"           // 正在填写申请（瞬时）
  | "login_required"    // 需要用户完成登录/验证
  | "reviewing"         // 等你检查后提交
  | "submitting"        // 正在提交（瞬时）
  | "submitted"         // 已投递（有演示回执）
  | "submission_unknown"// 提交结果待核实
  | "user_confirmed"    // 已投递 · 由你确认
  | "site_unavailable"  // 招聘网站暂时不可用
  | "manual_only"       // 需要在招聘网站完成
  | "interrupted";      // 准备过程已中断

/** 瞬时状态在页面刷新后会失去定时器 → 视为中断并保留已完成内容。 */
export const TRANSIENT_STATUSES: DemoAppStatus[] = ["materials", "filling", "submitting"];

export interface AppDisplay {
  label: string;
  tone: "open" | "warn" | "danger" | "accent" | "neutral";
  nextAction?: { label: string; kind: "review" | "login" | "facts" | "verify" | "continue" | "manual" };
  blocking: string[];
  canPrepare: boolean;
  canFill: boolean;
  canSubmit: boolean;
  evidence: string;   // 状态依据的一句话说明
}

export function displayFor(status: DemoAppStatus, options?: {
  missingFacts?: string[];
  receipt?: string | null;
  hasMaterial?: boolean;
}): AppDisplay {
  const missing = options?.missingFacts ?? [];
  switch (status) {
    case "conditions":
      // 活动阶段；刷新后的恢复由引擎转为 interrupted。
      return { label: "正在确认岗位条件", tone: "accent", nextAction: { label: "查看条件", kind: "continue" }, blocking: [], canPrepare: true, canFill: false, canSubmit: false, evidence: "核对岗位要求与你确认过的资料" };
    case "missing_facts":
      return { label: "还需补充资料", tone: "warn", nextAction: { label: "补充资料", kind: "facts" }, blocking: missing.map((f) => `还需补充：${f}`), canPrepare: true, canFill: false, canSubmit: false, evidence: "这份申请需要这些信息才能继续" };
    case "materials":
      return { label: "正在生成简历", tone: "accent", blocking: [], canPrepare: true, canFill: false, canSubmit: false, evidence: "基于你确认过的资料生成岗位版简历" };
    case "filling":
      return { label: "正在填写申请", tone: "accent", nextAction: { label: "查看进度", kind: "continue" }, blocking: [], canPrepare: true, canFill: true, canSubmit: false, evidence: "已在授权浏览器中开始填写" };
    case "login_required":
      return { label: "需要你完成登录", tone: "warn", nextAction: { label: "去完成登录", kind: "login" }, blocking: ["招聘网站需要登录（扫码/验证由你完成）"], canPrepare: true, canFill: true, canSubmit: false, evidence: "填写进行到登录步骤时暂停" };
    case "reviewing":
      return { label: "等你检查后提交", tone: "accent", nextAction: { label: "检查这份申请", kind: "review" }, blocking: [], canPrepare: true, canFill: true, canSubmit: true, evidence: "简历与申请表已准备好，尚未提交" };
    case "submitting":
      return { label: "正在提交", tone: "accent", blocking: [], canPrepare: false, canFill: false, canSubmit: false, evidence: "已按你的确认执行提交" };
    case "submitted":
      return { label: "已投递", tone: "open", nextAction: { label: "查看回执", kind: "review" }, blocking: [], canPrepare: false, canFill: false, canSubmit: false, evidence: options?.receipt ? `招聘网站回执：${options.receipt}` : "已收到招聘网站回执" };
    case "submission_unknown":
      return { label: "提交结果还需要确认", tone: "warn", nextAction: { label: "去招聘网站核实", kind: "verify" }, blocking: ["点击提交后没有收到明确回执"], canPrepare: false, canFill: false, canSubmit: false, evidence: "为避免重复投递，自动重试已暂停" };
    case "user_confirmed":
      return { label: "已投递 · 由你确认", tone: "open", nextAction: { label: "查看记录", kind: "review" }, blocking: [], canPrepare: false, canFill: false, canSubmit: false, evidence: "你人工核实了提交结果" };
    case "site_unavailable":
      return { label: "招聘网站暂时无法访问", tone: "danger", nextAction: { label: "稍后继续", kind: "continue" }, blocking: ["招聘网站暂时没有响应，简历与已填内容已保留"], canPrepare: true, canFill: false, canSubmit: false, evidence: "填写步骤被网站连接问题打断" };
    case "manual_only":
      return { label: "简历已就绪，去官网完成申请", tone: "neutral", nextAction: { label: "查看简历", kind: "manual" }, blocking: ["这家公司不支持辅助填写"], canPrepare: true, canFill: false, canSubmit: false, evidence: "简历已生成；申请需要你在公司官网自行完成" };
    case "interrupted":
      return { label: "准备过程已中断", tone: "warn", nextAction: { label: "检查后继续", kind: "continue" }, blocking: ["过程被中断，已完成内容已保留"], canPrepare: true, canFill: false, canSubmit: false, evidence: "任务中断后等待你确认继续；恢复时按缺少的步骤继续，不会跳到提交" };
    default:
      return { label: "准备中", tone: "neutral", blocking: [], canPrepare: true, canFill: false, canSubmit: false, evidence: "" };
  }
}

/** 找工作页的匹配建议文案：不使用百分比、不暗示录用概率。 */
export function matchDisplay(level: "good" | "try" | "confirm"): { label: string; tone: "open" | "accent" | "warn" } {
  if (level === "good") return { label: "比较适合", tone: "open" };
  if (level === "try") return { label: "可以尝试", tone: "accent" };
  return { label: "条件需确认", tone: "warn" };
}
