"use client";

// 同源 Web Lock 串行化读-改-写；先落盘再更新 UI，副作用不放进 React updater。
// storage 事件让其他标签页同步最新状态。所有内容都是独立的虚构演示数据。
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  applyAction, checkSubmittable, createInitialState, recoverOnLoad, STORAGE_VERSION,
  type Action, type DemoApplication, type DemoPrefs, type DemoProfile, type DemoState, type SubmitConfirmation,
} from "./engine";
import { useLocationSearch } from "../use-query";

const STORAGE_KEY = "oh-demo-v2";
const MODE_KEY = "oh-mode";
const now = () => new Date().toLocaleString("zh-CN", { hour12: false });

function read(): DemoState {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return createInitialState();
  const parsed = JSON.parse(raw) as DemoState;
  if (parsed.storageVersion !== STORAGE_VERSION) throw new Error("演示数据版本不兼容，请从“我的”重置演示数据");
  return parsed;
}

// 早期 v2 没有材料/表单身份；保留材料与历史，不沿用未绑定的审核。
function upgradeBindings(state: DemoState): DemoState {
  return { ...state, applications: Object.fromEntries(Object.entries(state.applications).map(([id, app]) => {
    const material = app.material ? { ...app.material, id: app.material.id || crypto.randomUUID() } : undefined;
    const unbound = app.form && (!app.form.id || app.form.materialId !== material?.id);
    return [id, { ...app, material, ...(unbound && !app.submission ? { form: undefined, status: "interrupted" } : {}) }];
  })) };
}

export type Mode = "demo" | "real";
type Result = Promise<string | undefined>;
export interface DemoStore {
  ready: boolean;
  error: string;
  mode: Mode;
  setMode: (mode: Mode) => void;
  state: DemoState;
  toggleFavorite: (jobId: string) => Result;
  completeOnboarding: (prefs?: Partial<DemoPrefs>) => Result;
  updateProfile: (patch: Partial<DemoProfile>) => Result;
  setPrefs: (patch: Partial<DemoPrefs>) => Result;
  startPreparation: (jobId: string) => Result;
  fillFact: (jobId: string, field: "weeklyDays" | "earliestStart", value: string) => Result;
  completeLogin: (jobId: string) => Result;
  continuePreparation: (jobId: string) => Result;
  regenerate: (jobId: string) => Result;
  submitApplication: (appId: string, confirmation: SubmitConfirmation) => Result;
  markVerifiedByUser: (appId: string, note: string) => Result;
  resetDemo: () => Result;
  getApplicationForJob: (jobId: string) => DemoApplication | undefined;
  getApplication: (id: string) => DemoApplication | undefined;
  listApplications: () => DemoApplication[];
  canSubmit: (appId: string) => { ok: boolean; reason?: string };
}
const DemoContext = createContext<DemoStore | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<DemoState>(createInitialState);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [mode, setModeState] = useState<Mode>("real");
  const timers = useRef(new Set<number>());
  const alive = useRef(false);
  const dispatchRef = useRef<(action: Action) => Result>(async () => "演示资料正在加载");
  const search = useLocationSearch();

  useEffect(() => {
    alive.current = true;
    const pendingTimers = timers.current;
    const initialize = async () => {
      try {
        if (!navigator.locks) throw new Error("当前浏览器不支持演示状态同步，请使用新版 Chrome");
        await navigator.locks.request(STORAGE_KEY, () => {
          if (!alive.current) return;
          const loaded = recoverOnLoad(upgradeBindings(read()), now);
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
          setState(loaded);
          const urlMode = new URLSearchParams(window.location.search).get("mode");
          const savedMode = urlMode || window.localStorage.getItem(MODE_KEY);
          if (savedMode === "real" || savedMode === "demo") setModeState(savedMode);
          setReady(true);
        });
      } catch (err) {
        if (alive.current) { setError(err instanceof Error ? err.message : "演示资料读取失败"); setReady(true); }
      }
    };
    void initialize();
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      try {
        if (event.key === STORAGE_KEY) setState(read());
        if (event.key === MODE_KEY) {
          const savedMode = window.localStorage.getItem(MODE_KEY);
          if (savedMode === "real" || savedMode === "demo") setModeState(savedMode);
        }
      } catch { setError("演示资料同步失败，请刷新后再试"); }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      alive.current = false;
      pendingTimers.forEach(window.clearTimeout);
      pendingTimers.clear();
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setMode = useCallback((next: Mode) => {
    setModeState(next);
    window.localStorage.setItem(MODE_KEY, next);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const next = new URLSearchParams(search).get("mode");
    if (next === "real" || next === "demo") setMode(next);
  }, [search, ready, setMode]);

  const dispatch = useCallback(async (action: Action): Result => {
    try {
      if (!navigator.locks) return "当前浏览器不支持演示状态同步";
      const result = await navigator.locks.request(STORAGE_KEY, () => {
        const current = read();
        const result = applyAction(current, action, now);
        if (result.state !== current) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(result.state));
        if (alive.current) { setState(result.state); setError(result.error ?? ""); }
        return result;
      });
      if (alive.current) {
        for (const effect of result.effects) {
          const timer = window.setTimeout(() => {
            timers.current.delete(timer);
            void dispatchRef.current(effect.action);
          }, effect.delayMs);
          timers.current.add(timer);
        }
      }
      return result.error;
    } catch (err) {
      const message = err instanceof Error ? `无法保存演示资料：${err.message}` : "无法保存演示资料，请刷新后重试";
      if (alive.current) setError(message);
      return message;
    }
  }, []);
  useEffect(() => { dispatchRef.current = dispatch; }, [dispatch]);

  const resetDemo = useCallback(async (): Result => {
    timers.current.forEach(window.clearTimeout);
    timers.current.clear();
    try {
      await navigator.locks.request(STORAGE_KEY, () => {
        const fresh = createInitialState();
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
        setState(fresh);
        setError("");
      });
    } catch { return "无法重置演示资料，请检查浏览器存储是否可用"; }
  }, []);

  const value = useMemo<DemoStore>(() => ({
    ready, error, mode, setMode, state, resetDemo,
    toggleFavorite: (jobId) => dispatch({ type: "TOGGLE_FAVORITE", jobId }),
    completeOnboarding: (prefs) => dispatch({ type: "COMPLETE_ONBOARDING", prefs }),
    updateProfile: (patch) => dispatch({ type: "UPDATE_PROFILE", patch }),
    setPrefs: (patch) => dispatch({ type: "SET_PREFS", patch }),
    startPreparation: (jobId) => dispatch({ type: "START_PREPARATION", jobId }),
    fillFact: (jobId, field, value) => dispatch({ type: "FILL_FACT", jobId, field, value }),
    completeLogin: (jobId) => dispatch({ type: "COMPLETE_LOGIN", jobId }),
    continuePreparation: (jobId) => dispatch({ type: "CONTINUE", jobId }),
    regenerate: (jobId) => dispatch({ type: "REGENERATE", jobId }),
    submitApplication: (appId, confirmation) => dispatch({ type: "SUBMIT", appId, confirmation }),
    markVerifiedByUser: (appId, note) => dispatch({ type: "MARK_VERIFIED", appId, note }),
    getApplicationForJob: (jobId) => state.applications[`app-${jobId}`],
    getApplication: (id) => state.applications[id],
    listApplications: () => Object.values(state.applications).reverse(),
    canSubmit: (appId) => checkSubmittable(state, appId),
  }), [state, ready, error, mode, setMode, dispatch, resetDemo]);
  return <DemoContext.Provider value={value}>{children}</DemoContext.Provider>;
}

export function useDemo(): DemoStore {
  const store = useContext(DemoContext);
  if (!store) throw new Error("useDemo 必须在 DemoProvider 内使用");
  return store;
}
export type { DemoApplication, DemoPrefs, DemoProfile, DemoState, SubmitConfirmation };
