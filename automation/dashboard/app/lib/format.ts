// 展示标签与日期格式（不伪造缺失事实：无数据显示“未提供”）。
export const STATUS_LABELS: Record<string, string> = {
  discovered: "已发现", drafted: "准备材料", blocked: "等待处理", filled: "已填表",
  cancelled: "暂未提交", applied: "已投递", submission_unknown: "结果待核实",
  interview: "面试中", offer: "已获 Offer", hired: "已入职", rejected: "未通过",
  no_response: "暂无回复", offer_declined: "已婉拒 Offer", withdrawn: "已撤回",
};
export const STATUS_OPTIONS = Object.entries(STATUS_LABELS);

export const PORTAL_LABELS: Record<string, string> = {
  bytedance: "字节招聘", tencent: "腾讯招聘", shixiseng: "实习僧",
  xiaohongshu: "小红书", bilibili: "哔哩哔哩", zhaopin: "智联招聘",
  boss: "BOSS直聘", nowcoder: "牛客", linkedin: "LinkedIn", freehire: "FreeHire",
  company: "公司官网", hotjob: "德勤 Hotjob", generic: "通用填表", portal: "手工记录",
  other: "其他渠道",
};

export const QUEUE_LABELS: Record<string, string> = {
  queued: "已加入队列", waiting_eval: "待评估", waiting_materials: "待材料",
  ready: "待准备", filling: "填写中", reviewing: "待审核",
  submission_unknown: "提交结果待核实", submitted: "已提交", blocked: "受阻",
};

export const STATE_LABELS: Record<string, string> = {
  open: "在招", expired: "已过期", closed: "已关闭",
};

export const SOURCE_STATE_LABELS: Record<string, string> = {
  open: "在招", closed_by_source: "站点确认关闭", expired: "已过期",
  not_found: "待核实（单次未找到）", missing_in_search: "暂未搜到",
  fetch_failed: "抓取失败", unknown: "待核实",
};

export const HEALTH_LABELS: Record<string, string> = {
  success: "正常", historical: "有历史数据", warning: "需要检查", error: "抓取失败",
  not_run: "尚未运行", inactive: "未接入", partial: "部分完成",
};

export const TASK_LABELS: Record<string, string> = {
  fill_job: "自动填写", refresh_source: "来源刷新",
};

export function portalLabel(value: string): string {
  return PORTAL_LABELS[value] || value || "其他渠道";
}
export function statusLabel(value: string): string {
  return STATUS_LABELS[value] || value;
}
export function queueLabel(value: string): string {
  return QUEUE_LABELS[value] || value;
}

export function shortDate(value: string | null | undefined): string {
  if (!value) return "未提供";
  return value.slice(0, 10);
}

export function daysUntil(dateStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(dateStr || "")) return null;
  const target = new Date(`${dateStr.slice(0, 10)}T00:00:00`);
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - now.getTime()) / 86400000);
}
