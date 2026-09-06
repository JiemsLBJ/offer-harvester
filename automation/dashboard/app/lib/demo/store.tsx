"use client";

// D1 演示状态层：全部状态保存在浏览器 localStorage（oh-demo-v1），与真实
// 数据库、简历文件和浏览器会话完全隔离。演示任务用本地定时器模拟阶段推进，
// 不发起任何网络请求、不上传文件、不触达真实投递。
//
// 设计要点：
// - 按岗位独立保存申请状态；重复操作回到现有申请（幂等）。
// - 场景分支由岗位数据的 scenario 决定（正常/缺资料/需登录/网站不可用/无回执/仅官网）。
// - 刷新后瞬时状态转为 interrupted（准备过程已中断，已完成内容已保留）。
// - 提交由用户在检查页显式确认；演示回执明确标注“演示”。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from "react";
import { DEMO_JOB_BY_ID, DEMO_PROFILE, type DemoJob, type DemoProfile } from "./data";
import { TRANSIENT_STATUSES, type DemoAppStatus } from "../display";

const STORAGE_KEY = "oh-demo-v1";

export interface DemoEvent {
  ts: string;
  label: string;
  detail?: string;
}

export interface DemoMaterial {
  version: number;         // 岗位版简历版本号
  baseVersion: number;     // 依据的基础资料版本
  filename: string;        // 企业实际收到的文件名（演示）
  adjustments: { kind: "reorder" | "polish" | "fact"; text: string }[];
  generatedAt: string;
}

export interface DemoApplication {
  id: string;              // app-<jobId>
  jobId: string;
  status: DemoAppStatus;
  missingFacts: string[];
  material?: DemoMaterial;
  form?: {
    site: string;          // 展示用投递站点
    fieldsFilled: string[];
    issues: string[];
    screenshotAt?: string; // 演示截图时间
  };
  submission?: {
    state: "submitted" | "unknown";
    attemptedAt: string;
    receipt?: string;
    confirmedByUserAt?: string;
    note?: string;
  };
  events: DemoEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface DemoPrefs {
  stage: string;     // 实习 / 应届 / 社招
  field: string;     // 方向
  city: string;      // 城市
}

export interface DemoState {
  onboarded: boolean;
  prefs: DemoPrefs;
  profile: DemoProfile;
  baseResumeVersion: number;
  favorites: string[];
  applications: Record<string, DemoApplication>;
}

const initialState: DemoState = {
  onboarded: false,
  prefs: { stage: "实习", field: "数据分析", city: "上海" },
  profile: DEMO_PROFILE,
  baseResumeVersion: 1,
  favorites: [],
  applications: {},
};

function now(): string {
  return new Date().toLocaleString("zh-CN", { hour12: false });
}

function load(): DemoState {
  if (typeof window === "undefined") return initialState;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState;
    const parsed = JSON.parse(raw) as DemoState;
    // 瞬时状态 → interrupted（保留已完成内容）
    for (const app of Object.values(parsed.applications ?? {})) {
      if (TRANSIENT_STATUSES.includes(app.status)) {
        app.status = "interrupted";
        app.events = [...(app.events ?? []), { ts: now(), label: "准备过程被中断", detail: "已完成的内容已保留，可检查后继续" }];
      }
    }
    return { ...initialState, ...parsed, profile: { ...DEMO_PROFILE, ...parsed.profile } };
  } catch {
    return initialState;
  }
}

export interface DemoStore {
  state: DemoState;
  isDemo: boolean;
  setMode: (mode: "demo" | "real") => void;
  mode: "demo" | "real";
  toggleFavorite: (jobId: string) => void;
  completeOnboarding: (prefs: Partial<DemoPrefs>, profile?: Partial<DemoProfile>) => void;
  updateProfile: (patch: Partial<DemoProfile>) => void;
  bumpBaseResume: () => void;
  getApplicationForJob: (jobId: string) => DemoApplication | undefined;
  getApplication: (id: string) => DemoApplication | undefined;
  listApplications: () => DemoApplication[];
  startPreparation: (jobId: string) => DemoApplication;
  fillMissingFact: (jobId: string, field: string, value: string) => void;
  completeLogin: (jobId: string) => void;
  continuePreparation: (jobId: string) => void;
  submitApplication: (appId: string) => void;
  markVerifiedByUser: (appId: string, note: string) => void;
  resetDemo: () => void;
}

const DemoContext = createContext<DemoStore | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<DemoState>(initialState);
  const [mode, setMode] = useState<"demo" | "real">("demo");
  const [ready, setReady] = useState(false);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    setState(load());
    setReady(true);
    return () => timers.current.forEach((t) => window.clearTimeout(t));
  }, []);

  useEffect(() => {
    if (ready && typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  }, [state, ready]);

  const patchApp = useCallback((appId: string, patch: Partial<DemoApplication> | ((app: DemoApplication) => Partial<DemoApplication>)) => {
    setState((current) => {
      const app = current.applications[appId];
      if (!app) return current;
      const resolved = typeof patch === "function" ? patch(app) : patch;
      const next: DemoApplication = { ...app, ...resolved, updatedAt: now() };
      return { ...current, applications: { ...current.applications, [appId]: next } };
    });
  }, []);

  const pushEvent = useCallback((appId: string, label: string, detail?: string) => {
    setState((current) => {
      const app = current.applications[appId];
      if (!app) return current;
      return {
        ...current,
        applications: {
          ...current.applications,
          [appId]: { ...app, updatedAt: now(), events: [...app.events, { ts: now(), label, detail }] },
        },
      };
    });
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    const t = window.setTimeout(fn, ms);
    timers.current.push(t);
  }, []);

  const getApplicationForJob = useCallback(
    (jobId: string) => Object.values(state.applications).find((a) => a.jobId === jobId),
    [state.applications],
  );

  /** 生成岗位版简历（演示）：材料随基础资料版本联动。 */
  const buildMaterial = useCallback((job: DemoJob, baseVersion: number): DemoMaterial => ({
    version: baseVersion,
    baseVersion,
    filename: `李晓阳-${job.company}-${job.title}.pdf`,
    adjustments: [
      { kind: "reorder", text: "把「电商销售数据分析」项目移到教育经历之前——与岗位的数据分析要求最相关。" },
      { kind: "polish", text: "项目描述改写为“结果+方法”表达，保留原始数字（10 万行、SQL 汇总）。" },
      { kind: "fact", text: "技能清单仅保留岗位要求相关的 4 项（Python、SQL、Excel、数据可视化）；未新增任何事实。" },
    ],
    generatedAt: now(),
  }), []);

  const startPreparation = useCallback((jobId: string): DemoApplication => {
    const job = DEMO_JOB_BY_ID.get(jobId);
    if (!job) throw new Error("岗位不存在");
    const existing = Object.values(state.applications).find((a) => a.jobId === jobId);
    if (existing) return existing; // 幂等：回到现有申请

    const appId = `app-${jobId}`;
    const app: DemoApplication = {
      id: appId,
      jobId,
      status: "conditions",
      missingFacts: job.scenario === "missing" ? ["每周可到岗天数"] : [],
      events: [{ ts: now(), label: "开始准备申请", detail: "范围：准备简历并上传到招聘网站填写申请；提交前会停下来等你检查" }],
      createdAt: now(),
      updatedAt: now(),
    };
    setState((current) => ({ ...current, applications: { ...current.applications, [appId]: app } }));

    // 阶段推进（模拟真实任务的固定阶段；不定时长 → 每步 1.4–2 秒，无假百分比）
    later(() => {
      pushEvent(appId, "正在整理岗位要求", "读取岗位的工作内容与任职要求");
      patchApp(appId, { status: "conditions" });
    }, 1500);
    later(() => {
      if (job.scenario === "missing") {
        patchApp(appId, { status: "missing_facts" });
        pushEvent(appId, "需要补充资料", "每周可到岗天数 —— 岗位明确要求，填写后才能继续");
        return;
      }
      pushEvent(appId, "正在生成简历", "基于你确认过的资料生成岗位版简历");
      patchApp(appId, { status: "materials", material: buildMaterial(job, state.baseResumeVersion) });
    }, 3200);
    later(() => {
      setState((current) => {
        const a = current.applications[appId];
        if (!a || a.status !== "materials") return current; // 缺资料分支已暂停
        return {
          ...current,
          applications: {
            ...current.applications,
            [appId]: {
              ...a, status: "filling", updatedAt: now(),
              form: {
                site: `${job.company} 招聘网站`,
                fieldsFilled: ["姓名", "手机号", "邮箱", "教育经历", "项目经历"],
                issues: job.scenario === "unknown_result" ? ["「预计到岗时间」为选填项，未填写"] : [],
                screenshotAt: now(),
              },
              events: [...a.events, { ts: now(), label: "正在填写申请", detail: `上传 ${a.material?.filename ?? "定向简历"} 并填写已确认字段` }],
            },
          },
        };
      });
    }, 5600);
    later(() => {
      setState((current) => {
        const a = current.applications[appId];
        if (!a || a.status !== "filling") return current;
        if (job.scenario === "login") {
          return {
            ...current,
            applications: {
              ...current.applications,
              [appId]: { ...a, status: "login_required", updatedAt: now(), events: [...a.events, { ts: now(), label: "需要你完成登录", detail: "招聘网站在填写前要求登录（扫码/验证由你完成）" }] },
            },
          };
        }
        if (job.scenario === "site_down") {
          return {
            ...current,
            applications: {
              ...current.applications,
              [appId]: { ...a, status: "site_unavailable", updatedAt: now(), events: [...a.events, { ts: now(), label: "招聘网站暂时没有响应", detail: "简历与已填内容已保留，稍后可继续" }] },
            },
          };
        }
        return {
          ...current,
          applications: {
            ...current.applications,
            [appId]: {
              ...a, status: "reviewing", updatedAt: now(),
              events: [...a.events, { ts: now(), label: "填写完成，等你检查", detail: "已保留填写后的申请页面；提交前会再和你确认一次" }],
            },
          },
        };
      });
    }, 7600);
    return app;
  }, [state.applications, state.baseResumeVersion, later, patchApp, pushEvent, buildMaterial]);

  const fillMissingFact = useCallback((jobId: string, field: string, value: string) => {
    const job = DEMO_JOB_BY_ID.get(jobId);
    if (!job) return;
    const appId = `app-${jobId}`;
    patchApp(appId, (a) => ({ missingFacts: a.missingFacts.filter((f) => f !== field) }));
    setState((current) => ({
      ...current,
      profile: { ...current.profile, missing: current.profile.missing.filter((f) => f !== field) },
      applications: {
        ...current.applications,
        [appId]: {
          ...current.applications[appId],
          status: "materials",
          updatedAt: now(),
          material: buildMaterial(job, current.baseResumeVersion),
          events: [
            ...(current.applications[appId]?.events ?? []),
            { ts: now(), label: `已补充：${field}（${value}）`, detail: "资料已更新，继续生成岗位版简历" },
          ],
        },
      },
    }));
    later(() => {
      pushEvent(appId, "简历已重新生成", "岗位版简历已包含你补充的信息");
      patchApp(appId, { status: "filling" });
    }, 1800);
    later(() => {
      setState((current) => {
        const a = current.applications[appId];
        if (!a || a.status !== "filling") return current;
        return {
          ...current,
          applications: {
            ...current.applications,
            [appId]: {
              ...a, status: "reviewing", updatedAt: now(),
              form: {
                site: `${job.company} 招聘网站`,
                fieldsFilled: ["姓名", "手机号", "邮箱", "教育经历", "项目经历", "每周可到岗天数"],
                issues: [],
                screenshotAt: now(),
              },
              events: [...a.events, { ts: now(), label: "填写完成，等你检查", detail: "已保留填写后的申请页面；提交前会再和你确认一次" }],
            },
          },
        };
      });
    }, 3800);
  }, [patchApp, pushEvent, later, buildMaterial]);

  const completeLogin = useCallback((jobId: string) => {
    const appId = `app-${jobId}`;
    pushEvent(appId, "登录完成，继续填写", "你完成了招聘网站登录");
    patchApp(appId, { status: "filling" });
    later(() => {
      setState((current) => {
        const a = current.applications[appId];
        if (!a) return current;
        return {
          ...current,
          applications: {
            ...current.applications,
            [appId]: {
              ...a, status: "reviewing", updatedAt: now(),
              form: {
                site: "星野智能 招聘网站",
                fieldsFilled: ["姓名", "手机号", "邮箱", "教育经历", "项目经历"],
                issues: [],
                screenshotAt: now(),
              },
              events: [...a.events, { ts: now(), label: "填写完成，等你检查", detail: "已保留填写后的申请页面" }],
            },
          },
        };
      });
    }, 2000);
  }, [patchApp, pushEvent, later]);

  const continuePreparation = useCallback((jobId: string) => {
    const job = DEMO_JOB_BY_ID.get(jobId);
    const appId = `app-${jobId}`;
    if (!job) return;
    if (job.scenario === "site_down") {
      // 网站仍不可用：保持 site_unavailable，说明已保留内容
      pushEvent(appId, "尝试继续，但网站仍无响应", "简历与已填内容保持不变；稍后可再试");
      return;
    }
    patchApp(appId, { status: "reviewing" });
    pushEvent(appId, "继续完成填写", "已恢复到检查步骤");
  }, [patchApp, pushEvent]);

  const submitApplication = useCallback((appId: string) => {
    const app = state.applications[appId];
    if (!app) return;
    const job = DEMO_JOB_BY_ID.get(app.jobId);
    patchApp(appId, { status: "submitting" });
    pushEvent(appId, "正在提交", "已按你针对这一岗位的确认执行提交");
    later(() => {
      if (job?.scenario === "unknown_result") {
        patchApp(appId, {
          status: "submission_unknown",
          submission: { state: "unknown", attemptedAt: now() },
        });
        pushEvent(appId, "提交动作已完成，但未收到明确回执", "为避免重复投递，自动重试已暂停；请到招聘网站核实");
      } else {
        const receipt = "演示回执：系统提示「投递成功」";
        patchApp(appId, {
          status: "submitted",
          submission: { state: "submitted", attemptedAt: now(), receipt },
        });
        pushEvent(appId, "申请已提交", `收到招聘网站回执（${receipt}）`);
      }
    }, 1800);
  }, [state.applications, patchApp, pushEvent, later]);

  const markVerifiedByUser = useCallback((appId: string, note: string) => {
    patchApp(appId, (a) => ({
      status: "user_confirmed",
      submission: { ...(a.submission ?? { state: "unknown", attemptedAt: now() }), state: "submitted", confirmedByUserAt: now(), note, receipt: a.submission?.receipt ?? "由你确认（人工核实）" },
    }));
    pushEvent(appId, "已由你确认投递成功", note || "你在招聘网站核实了提交结果");
  }, [patchApp, pushEvent]);

  const toggleFavorite = useCallback((jobId: string) => {
    setState((current) => ({
      ...current,
      favorites: current.favorites.includes(jobId)
        ? current.favorites.filter((id) => id !== jobId)
        : [...current.favorites, jobId],
    }));
  }, []);

  const completeOnboarding = useCallback((prefs: Partial<DemoPrefs>, profile?: Partial<DemoProfile>) => {
    setState((current) => ({
      ...current,
      onboarded: true,
      prefs: { ...current.prefs, ...prefs },
      profile: profile ? { ...current.profile, ...profile } : current.profile,
    }));
  }, []);

  const updateProfile = useCallback((patch: Partial<DemoProfile>) => {
    setState((current) => ({ ...current, profile: { ...current.profile, ...patch } }));
  }, []);

  const bumpBaseResume = useCallback(() => {
    setState((current) => ({ ...current, baseResumeVersion: current.baseResumeVersion + 1 }));
  }, []);

  const resetDemo = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    if (typeof window !== "undefined") window.localStorage.removeItem(STORAGE_KEY);
    setState(initialState);
  }, []);

  const value = useMemo<DemoStore>(() => ({
    state,
    isDemo: mode === "demo",
    mode,
    setMode,
    toggleFavorite,
    completeOnboarding,
    updateProfile,
    bumpBaseResume,
    getApplicationForJob,
    getApplication: (id: string) => state.applications[id],
    listApplications: () => Object.values(state.applications).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    startPreparation,
    fillMissingFact,
    completeLogin,
    continuePreparation,
    submitApplication,
    markVerifiedByUser,
    resetDemo,
  }), [state, mode, toggleFavorite, completeOnboarding, updateProfile, bumpBaseResume,
    getApplicationForJob, startPreparation, fillMissingFact, completeLogin,
    continuePreparation, submitApplication, markVerifiedByUser, resetDemo]);

  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoStore {
  const store = useContext(DemoContext);
  if (!store) throw new Error("useDemo 必须在 DemoProvider 内使用");
  return store;
}
