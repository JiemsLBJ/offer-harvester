// D1 演示数据：全部为虚构公司、人物与申请记录，与真实数据库、简历文件和
// 浏览器会话完全隔离。演示数据仅存在于浏览器 localStorage（键 oh-demo-v1）。
// 公司、联系方式、岗位要求均为编写示例，不指向任何真实招聘信息。

export type MatchLevel = "good" | "try" | "confirm";

export interface MatchReason {
  requirement: string;   // 岗位要求
  fact: string;          // 我的事实（已确认资料）
  evidence: string;      // 对应依据
}

export interface DemoJob {
  id: string;
  title: string;
  company: string;
  location: string;
  employmentType: string;   // 实习 / 校招 / 社招
  workMode: string;         // 现场办公 / 混合办公 / 线上实习
  salary: string | null;    // null → 薪资未公布
  daysPerWeek?: string;
  duration?: string;
  postedAt: string;         // 招聘发布时间
  firstSeenAt: string;      // 首次发现时间（与发布时间分开）
  infoUpdatedAt: string;    // 信息获取时间
  sourceName: string;       // 展示用来源名（不暴露 provider 实现词）
  deadline: string | null;  // 可靠截止日期；null = 未公布
  match: { level: MatchLevel; reasons: MatchReason[]; note?: string };
  workContent: string;
  requirements: string;
  minWeeklyDays?: number;   // 岗位明确要求的每周到岗天数（可靠条件）
  fillSupported: boolean;   // 是否支持辅助填写（ false → 准备简历／去官网完成）
  scenario: "normal" | "login" | "missing" | "site_down" | "unknown_result" | "manual_only";
  siteDown?: boolean;       // 列表/详情显示“暂时无法更新，以下为上次获取的信息”
}

export const DEMO_JOBS: DemoJob[] = [
  {
    id: "job-yunshan-da",
    title: "数据分析实习生",
    company: "云杉科技",
    location: "上海",
    employmentType: "实习",
    workMode: "现场办公 · 每周 4–5 天",
    salary: "220 元/天",
    duration: "实习 3 个月起",
    postedAt: "2026-09-02",
    firstSeenAt: "2026-09-04",
    infoUpdatedAt: "2026-09-06 08:40",
    sourceName: "公司官网",
    deadline: "2026-09-28",
    match: {
      level: "good",
      reasons: [
        { requirement: "熟练使用 SQL 与 Python 进行数据分析", fact: "你确认过：课程项目中用 Python 和 SQL 完成销售数据分析", evidence: "项目「电商销售数据分析」——用 pandas 清洗 10 万行订单数据并写出 SQL 汇总" },
        { requirement: "本科在读，数据相关专业优先", fact: "你确认过：华东大学 数据科学专业 本科在读", evidence: "教育经历（2023–2027）" },
      ],
      note: "工作内容与你确认过的项目经历方向一致。",
    },
    workContent: "1. 支持增长团队日常数据提取与报表搭建；\n2. 参与用户行为分析，输出周报与专题分析；\n3. 协助搭建和优化自动化看板；\n4. 与产品、运营同事协作完成专题复盘。",
    requirements: "1. 本科在读，数据、统计、计算机相关专业优先；\n2. 熟练使用 SQL，会 Python 数据分析更佳；\n3. 每周可实习 4 天以上，持续 3 个月；\n4. 细心，对数据敏感，沟通清楚。",
    minWeeklyDays: 4,
    fillSupported: true,
    scenario: "normal",
  },
  {
    id: "job-lantu-ba",
    title: "商业分析实习生",
    company: "澜途数据",
    location: "上海",
    employmentType: "实习",
    workMode: "混合办公 · 每周 3–4 天",
    salary: "180 元/天",
    duration: "实习 4 个月",
    postedAt: "2026-09-01",
    firstSeenAt: "2026-09-03",
    infoUpdatedAt: "2026-09-06 08:40",
    sourceName: "公司官网",
    deadline: "2026-09-20",
    match: {
      level: "try",
      reasons: [
        { requirement: "了解常见分析方法（漏斗、留存、AB 测试）", fact: "你确认过：修过《统计学》与《市场调研》课程", evidence: "教育经历中的课程记录" },
        { requirement: "每周到岗 4 天以上", fact: "你还没有确认每周可到岗天数", evidence: "这份申请需要你补充这一项" },
      ],
    },
    workContent: "1. 协助顾问团队完成行业与竞品研究；\n2. 整理访谈与调研数据，输出结构化纪要；\n3. 参与客户报告的图表制作与校对。",
    requirements: "1. 本科及以上在读；\n2. 对商业分析有兴趣，Office 熟练；\n3. 每周到岗 4 天以上；\n4. 有咨询、研究类实习经历者优先。",
    minWeeklyDays: 4,
    fillSupported: true,
    scenario: "missing",
  },
  {
    id: "job-xingye-ai",
    title: "AI 产品实习生",
    company: "星野智能",
    location: "北京",
    employmentType: "实习",
    workMode: "现场办公 · 每周 5 天",
    salary: "260 元/天",
    duration: "实习 6 个月",
    postedAt: "2026-08-30",
    firstSeenAt: "2026-09-01",
    infoUpdatedAt: "2026-09-06 08:40",
    sourceName: "公司官网",
    deadline: "2026-10-08",
    match: {
      level: "try",
      reasons: [
        { requirement: "对 AI 产品有热情，会写体验报告或竞品分析", fact: "你确认过：技能中包含「数据可视化」与「用户调研」", evidence: "技能清单（你确认过的资料）" },
        { requirement: "能保证每周 5 天到岗", fact: "你还没有确认每周可到岗天数", evidence: "这份申请需要你补充这一项" },
      ],
      note: "办公地点在北京，与你的偏好城市（上海）不同，请确认是否接受。",
    },
    workContent: "1. 跟进 AI 助手产品的日常体验与问题反馈；\n2. 输出竞品功能拆解与月度对比；\n3. 协助整理用户访谈结论。",
    requirements: "1. 本科在读，不限专业；\n2. 长期深度使用 AI 产品，有独立判断；\n3. 每周 5 天，实习 6 个月以上；\n4. 文字表达清晰。",
    minWeeklyDays: 5,
    fillSupported: true,
    scenario: "login",
  },
  {
    id: "job-qingwu-ir",
    title: "行业研究实习生",
    company: "青梧咨询",
    location: "上海",
    employmentType: "实习",
    workMode: "现场办公 · 每周 4–5 天",
    salary: "200 元/天",
    duration: "实习 3 个月",
    postedAt: "2026-08-28",
    firstSeenAt: "2026-08-30",
    infoUpdatedAt: "2026-09-06 08:40",
    sourceName: "招聘网站",
    deadline: "2026-09-12",
    match: {
      level: "good",
      reasons: [
        { requirement: "有行业研究或咨询类项目经历", fact: "你确认过：课程项目「电商销售数据分析」包含行业对比部分", evidence: "项目经历（你确认过的资料）" },
        { requirement: "中文写作能力强", fact: "你确认过：技能中包含「报告撰写」", evidence: "技能清单（你确认过的资料）" },
      ],
      note: "截止日期临近（9 月 12 日），如感兴趣建议尽快准备。",
    },
    workContent: "1. 协助完成消费行业月度报告的数据更新；\n2. 跟踪公司公告与新闻，整理要点；\n3. 参与专家访谈纪要整理。",
    requirements: "1. 经济、金融、数据相关专业在读；\n2. 中文写作扎实，会用 Excel；\n3. 每周 4–5 天，尽快到岗。",
    fillSupported: true,
    scenario: "unknown_result",
  },
  {
    id: "job-yuanfan-ops",
    title: "数据运营实习生",
    company: "远帆集团",
    location: "杭州",
    employmentType: "实习",
    workMode: "现场办公 · 每周 4 天",
    salary: "150 元/天",
    duration: "实习 2–3 个月",
    postedAt: "2026-08-25",
    firstSeenAt: "2026-08-27",
    infoUpdatedAt: "2026-09-05 21:10",
    sourceName: "公司官网",
    deadline: null,
    match: {
      level: "try",
      reasons: [
        { requirement: "会用 Excel 做日常数据整理", fact: "你确认过：技能中包含「Excel」与「SQL」", evidence: "技能清单（你确认过的资料）" },
      ],
      note: "未公布截止日期；办公地点在杭州。",
    },
    workContent: "1. 门店运营数据的日报与周报维护；\n2. 协助盘点促销活动的数据效果；\n3. 其他运营支持工作。",
    requirements: "1. 在读本科生；\n2. Excel 熟练（透视表、函数）；\n3. 每周 4 天，2 个月以上。",
    fillSupported: true,
    scenario: "site_down",
  },
  {
    id: "job-beichen-risk",
    title: "风控数据实习生",
    company: "北辰银行",
    location: "上海",
    employmentType: "实习",
    workMode: "现场办公 · 每周 5 天",
    salary: null,
    duration: "实习 6 个月",
    postedAt: "2026-08-20",
    firstSeenAt: "2026-08-22",
    infoUpdatedAt: "2026-09-04 19:30",
    sourceName: "公司官网",
    deadline: "2026-10-31",
    match: {
      level: "confirm",
      reasons: [
        { requirement: "金融、统计或计算机相关专业", fact: "你确认过：数据科学专业在读", evidence: "教育经历" },
        { requirement: "了解信贷风控基本概念", fact: "你还没有确认过相关经历", evidence: "建议先确认资料，再决定是否申请" },
      ],
      note: "这家公司需要在官网自行完成申请，我们可以帮你准备好简历。",
    },
    workContent: "1. 协助风控模型的数据准备与监控报表；\n2. 整理信贷策略的回归测试结果。",
    requirements: "1. 金融、统计、计算机相关专业在读；\n2. 了解 SQL 与基础建模概念；\n3. 每周 5 天。",
    minWeeklyDays: 5,
    fillSupported: false,
    scenario: "manual_only",
  },
];

export const DEMO_JOB_BY_ID = new Map(DEMO_JOBS.map((job) => [job.id, job]));

/** 虚构的已确认资料（演示识别结果，可编辑） */
export interface DemoProfile {
  name: string;
  email: string;
  phone: string;
  city: string;
  education: { school: string; major: string; degree: string; years: string }[];
  projects: { name: string; role: string; points: string }[];
  skills: string[];
}

export const DEMO_PROFILE: DemoProfile = {
  name: "李晓阳（演示）",
  email: "demo.user@example.com",
  phone: "138****0000",
  city: "上海",
  education: [
    { school: "华东大学", major: "数据科学", degree: "本科在读", years: "2023 – 2027" },
  ],
  projects: [
    {
      name: "电商销售数据分析（课程项目）",
      role: "独立完成",
      points: "用 Python 清洗 10 万行订单数据；编写 SQL 汇总各品类销售；输出可视化报告与 3 条运营建议。",
    },
  ],
  skills: ["Python（pandas）", "SQL", "Excel", "数据可视化", "报告撰写", "用户调研"],
};

export const DEMO_RESUME_BASE = {
  filename: "李晓阳-数据分析-基础简历.pdf",
  updatedAt: "2026-09-06 09:12",
};

/** 简历预览（演示排版，真实产品使用既有模板与事实规范生成） */
export function resumePreviewHtml(profile: DemoProfile & { weeklyDays?: number; earliestStart?: string }, jobTitle?: string): string {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
  const title = jobTitle ? `${jobTitle} · 定向简历` : "基础简历";
  const education = ["<h5>教育经历</h5>", ...profile.education.map((e) => `<div><b>${escape(e.school)}</b> · ${escape(e.major)} · ${escape(e.degree)}<div class="tiny">${escape(e.years)}</div></div>`)];
  const projects = ["<h5>项目经历</h5>", ...profile.projects.map((p) => `<div><b>${escape(p.name)}</b>（${escape(p.role)}）<ul><li>${escape(p.points)}</li></ul></div>`)];
  return [
    `<div class="r-head"><h4>${escape(profile.name)}</h4>`,
    `<div class="tiny">${escape(profile.phone)} · ${escape(profile.email)} · 求职意向：${escape(profile.city)} · ${escape(title)}</div></div>`,
    ...(jobTitle ? [...projects, ...education] : [...education, ...projects]),
    `<h5>技能</h5>`,
    `<div>${profile.skills.map(escape).join(" · ")}</div>`,
    ...(profile.weeklyDays || profile.earliestStart ? ["<h5>到岗安排</h5>", `<div>${profile.weeklyDays ? `每周 ${profile.weeklyDays} 天` : "到岗天数待确认"}${profile.earliestStart ? ` · 最早 ${escape(profile.earliestStart)}` : ""}</div>`] : []),
  ].join("");
}
