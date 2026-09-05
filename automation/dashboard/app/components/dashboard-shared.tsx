"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@fluentui/react-components";
import { api, ApiError } from "@/app/lib/api";
import { daysUntil, portalLabel, shortDate, statusLabel, TASK_LABELS } from "@/app/lib/format";
import { PrivateTabs } from "@/app/components/shell";
import { ApplicationDrawer } from "@/app/components/application-drawer";
import type {
  Application, BrowserSessionInfo, BrowserTabInfo, DashboardPayload, TaskInfo,
} from "@/app/lib/types";

export function useDashboard() {
  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [sessions, setSessions] = useState<BrowserSessionInfo[]>([]);
  const [tabs, setTabs] = useState<BrowserTabInfo[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [dash, taskList, sessionList, tabList] = await Promise.all([
        api.dashboard(), api.tasks(), api.browserSessions().catch(() => ({ sessions: [] })), api.browserTabs().catch(() => ({ tabs: [] })),
      ]);
      setPayload(dash);
      setTasks(taskList.tasks);
      setSessions(sessionList.sessions);
      setTabs(tabList.tabs);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法连接本机数据服务");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const call = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }, [load]);

  return { payload, tasks, sessions, tabs, error, busy, load, call, setError };
}

export function TaskList({ tasks }: { tasks: TaskInfo[] }) {
  if (!tasks.length) return null;
  return (
    <section className="panel" style={{ marginBottom: 18 }} aria-label="后台任务进度">
      <div className="panel-heading">
        <div><h2>后台任务</h2><p>填表与抓取在后台串行执行，完成或失败都会显示原因</p></div>
      </div>
      <div style={{ padding: "0 18px 14px", display: "grid", gap: 8 }}>
        {tasks.map((task) => (
          <div key={task.id} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13.5 }}>
            <span className={`badge badge-${task.status === "succeeded" ? "open" : task.status === "failed" ? "failed" : task.status === "running" ? "queued" : "neutral"}`}>
              {{ queued: "排队中", running: "执行中", succeeded: "已完成", partial: "部分完成", failed: "失败", interrupted: "已中断" }[task.status] || task.status}
            </span>
            <span>{TASK_LABELS[task.kind] || task.kind}</span>
            <span style={{ color: "var(--text-muted)" }}>
              {task.kind === "refresh_source" ? String(task.params?.source || "") : ""}
              {task.error ? ` — ${task.error}` : task.progress?.length ? ` — ${task.progress[task.progress.length - 1]?.message}` : ""}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Overview() {
  const { payload, tasks, sessions, error, busy, load, call } = useDashboard();
  const [selected, setSelected] = useState<Application | null>(null);

  if (error) {
    return (
      <main className="page-wrap">
        <PrivateTabs />
        <div className="error-banner" role="alert">
          <strong>无法连接本机数据服务：</strong><span>{error}</span>
          <button onClick={() => void load()}>重试</button>
        </div>
      </main>
    );
  }
  if (!payload) {
    return <main className="page-wrap"><PrivateTabs /><div className="skeleton">{[1, 2, 3, 4].map((i) => <span key={i} />)}</div></main>;
  }

  const today = new Date().toISOString().slice(0, 10);
  const apps = payload.applications;
  const todos = apps.filter((a) => a.next_action_date && a.next_action_date.slice(0, 10) <= today
    && !["hired", "rejected", "no_response", "offer_declined", "withdrawn"].includes(a.status));
  const reviewing = apps.filter((a) => a.status === "filled");
  const pendingResult = apps.filter((a) => a.status === "submission_unknown");
  const closingSoon = apps.filter((a) => {
    const days = daysUntil(a.deadline);
    return days !== null && days >= 0 && days <= 7;
  });
  const interviews = apps.filter((a) => a.status === "interview");
  const gaps = payload.requirements.filter((r) => ["missing", "unmapped", "manual_sensitive"].includes(r.resolution_status));

  return (
    <main className="page-wrap">
      <PrivateTabs />
      <h1 className="page-title">今日求职工作台</h1>
      <p className="page-sub">私人看板：只在本机运行，展示你的投递进度、待办与浏览器状态。</p>

      <TaskList tasks={tasks} />

      <section className="metric-strip" aria-label="待办概览">
        <Link href="/dashboard/pipeline?filter=todo" className="metric" style={{ textDecoration: "none" }}>
          <span>今日待办</span><strong>{todos.length}</strong>
          <small>下一步日期已到或已过</small>
        </Link>
        <Link href="/dashboard/pipeline?status=filled" className="metric" style={{ textDecoration: "none" }}>
          <span>待审核</span><strong>{reviewing.length}</strong>
          <small>已填表等待人工检查</small>
        </Link>
        <Link href="/dashboard/requirements" className="metric" style={{ textDecoration: "none" }}>
          <span>资料缺口</span><strong>{gaps.length}</strong>
          <small>缺失或需人工填写的字段</small>
        </Link>
        <span className="metric">
          <span>临近截止</span><strong>{closingSoon.length}</strong>
          <small>7 天内截止的申请</small>
        </span>
        <span className="metric">
          <span>面试中</span><strong>{interviews.length}</strong>
          <small>{interviews[0] ? interviews[0].company : "暂无进行中的面试"}</small>
        </span>
        <span className="metric">
          <span>结果待核实</span><strong>{pendingResult.length}</strong>
          <small>提交后未取得明确回执</small>
        </span>
        <span className="metric">
          <span>当前浏览器</span><strong>{sessions.length}</strong>
          <small>{sessions[0] ? `共 ${sessions.reduce((n, s) => n + s.tabs, 0)} 个标签页在保留中` : "没有常驻审核浏览器"}</small>
        </span>
      </section>

      <div className="jobs-layout" style={{ gridTemplateColumns: "minmax(0,1fr)" }}>
        <section className="panel">
          <div className="panel-heading">
            <div><h2>近期活动</h2><p>最近更新的申请与状态变化</p></div>
            <Button size="small" disabled={busy} onClick={() => void call(() => api.syncLocal())}>同步本机记录</Button>
          </div>
          <div className="job-list">
            {apps.slice(0, 8).map((app) => (
              <button key={app.id} className="job-row" onClick={() => setSelected(app)}>
                <span className="job-logo" aria-hidden>{(app.company || "?").slice(0, 1)}</span>
                <span className="job-row-main">
                  <span className="job-row-title">{app.company}</span>
                  <span className="job-row-company">{app.title}</span>
                </span>
                <span className="job-row-side">
                  <span className="badge badge-neutral">{portalLabel(app.portal)}</span>
                  <span className={`badge badge-${app.status === "applied" || app.status === "interview" || app.status === "offer" ? "submitted" : app.status === "submission_unknown" ? "expired" : "neutral"}`}>
                    {statusLabel(app.status)}
                  </span>
                  <span className="job-row-meta">{app.next_action_date ? `下一步 ${shortDate(app.next_action_date)}` : shortDate(app.updated_at)}</span>
                </span>
              </button>
            ))}
            {!apps.length && (
              <div className="empty-state">
                <span>还没有申请记录。在岗位发现页加入准备队列，或完成一次填表后会自动出现。</span>
              </div>
            )}
          </div>
        </section>
      </div>

      {selected && (
        <ApplicationDrawer
          application={selected}
          busy={busy}
          onClose={() => setSelected(null)}
          onChange={setSelected}
          onSave={() => void call(async () => {
            const result = await api.updateApplication(selected.id, selected);
            setSelected(result.application);
          })}
        />
      )}
    </main>
  );
}


