"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueryParams } from "@/app/lib/use-query";
import { Button, Input, Select } from "@fluentui/react-components";
import { api } from "@/app/lib/api";
import { daysUntil, portalLabel, statusLabel, STATUS_OPTIONS } from "@/app/lib/format";
import { PrivateTabs } from "@/app/components/shell";
import { ApplicationDrawer } from "@/app/components/application-drawer";
import { TaskList, useDashboard } from "@/app/components/dashboard-shared";
import type { Application } from "@/app/lib/types";

const COLUMNS = [
  { key: "preparing", title: "准备中", statuses: ["discovered", "drafted", "blocked", "filled", "cancelled"] },
  { key: "applied", title: "已投递", statuses: ["applied", "submission_unknown"] },
  { key: "interview", title: "面试", statuses: ["interview"] },
  { key: "result", title: "结果", statuses: ["offer", "hired", "rejected", "no_response", "offer_declined", "withdrawn"] },
];

function Pipeline() {
  const params = useQueryParams();
  const { payload, tasks, error, busy, load, call } = useDashboard();
  const [view, setView] = useState<"kanban" | "list">("kanban");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState(params.get("status") || "");
  const [selected, setSelected] = useState<Application | null>(null);

  useEffect(() => {
    const status = params.get("status");
    if (status) setStatusFilter(status);
    if (params.get("filter") === "todo") setQuery("");
  }, [params]);

  const applications = useMemo(() => {
    const apps = payload?.applications || [];
    const needle = query.trim().toLowerCase();
    return apps.filter((app) => {
      if (statusFilter && app.status !== statusFilter) return false;
      if (needle && !`${app.company} ${app.title} ${app.portal} ${app.tags.join(" ")}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [payload, query, statusFilter]);

  if (error) {
    return (
      <main className="page-wrap">
        <PrivateTabs />
        <div className="error-banner" role="alert"><strong>无法连接本机数据服务：</strong><span>{error}</span><button onClick={() => void load()}>重试</button></div>
      </main>
    );
  }
  if (!payload) {
    return <main className="page-wrap"><PrivateTabs /><div className="skeleton">{[1, 2, 3, 4].map((i) => <span key={i} />)}</div></main>;
  }

  return (
    <main className="page-wrap">
      <PrivateTabs />
      <h1 className="page-title">投递管线</h1>
      <p className="page-sub">每个岗位都知道下一步做什么；状态修改只写本机记录与 tracker，不触发网站提交。</p>

      <TaskList tasks={tasks} />

      <div className="filter-bar">
        <div className="filter-input" style={{ flex: "1 1 220px" }}>
          <Input
            value={query}
            onChange={(_, d) => setQuery(d.value)}
            placeholder="搜索公司、岗位、渠道或标签"
            aria-label="搜索申请"
          />
        </div>
        <Select value={statusFilter} onChange={(_, d) => setStatusFilter(d.value)} aria-label="状态筛选">
          <option value="">全部状态</option>
          {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
        <Button size="small" onClick={() => setView(view === "kanban" ? "list" : "kanban")}>
          {view === "kanban" ? "切换紧凑列表" : "切换看板"}
        </Button>
        <span className="source-tag">{applications.length} 个申请</span>
      </div>

      {view === "kanban" ? (
        <div className="kanban">
          {COLUMNS.map((column) => {
            const jobs = applications.filter((app) => column.statuses.includes(app.status));
            return (
              <section className="kanban-col" key={column.key} aria-label={column.title}>
                <header><span>{column.title}</span><span>{jobs.length}</span></header>
                {jobs.map((app) => {
                  const overdue = daysUntil(app.next_action_date) !== null && daysUntil(app.next_action_date)! < 0;
                  return (
                    <article className="app-card" key={app.id}>
                      <button className="text-action" style={{ padding: 0, fontSize: 13.5, color: "var(--text)", fontWeight: 600 }} onClick={() => setSelected(app)}>
                        {app.company}
                      </button>
                      <span className="muted">{app.title}</span>
                      <div style={{ display: "flex", gap: 6, margin: "6px 0", flexWrap: "wrap" }}>
                        <span className="badge badge-neutral">{portalLabel(app.portal)}</span>
                        {app.status === "submission_unknown" && <span className="badge badge-expired">结果待核实</span>}
                        {overdue && <span className="badge badge-expired">下一步已逾期</span>}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <Select
                          size="small"
                          value={app.status}
                          aria-label={`更新${app.company}的状态`}
                          onChange={(event) =>
                            void call(() => api.updateApplication(app.id, {
                              status: (event.target as HTMLSelectElement).value,
                              source: "user_reported",
                            }))}
                        >
                          {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </Select>
                        {app.url && (
                          <Button size="small" onClick={() => void call(() => api.browserFocus(app.id))} title="聚焦原浏览器标签页">
                            聚焦页面
                          </Button>
                        )}
                      </div>
                      <footer style={{ marginTop: 6, display: "flex", justifyContent: "space-between" }} className="muted">
                        <span>{app.next_action || "尚未设置下一步"}</span>
                        <small>{app.next_action_date ? app.next_action_date.slice(0, 10) : app.updated_at?.slice(0, 10)}</small>
                      </footer>
                    </article>
                  );
                })}
                {!jobs.length && <div className="empty-state"><span>这个阶段暂时没有岗位。</span></div>}
              </section>
            );
          })}
        </div>
      ) : (
        <section className="panel">
          <div className="job-list">
            {applications.map((app) => (
              <button key={app.id} className="job-row" onClick={() => setSelected(app)}>
                <span className="job-logo" aria-hidden>{(app.company || "?").slice(0, 1)}</span>
                <span className="job-row-main">
                  <span className="job-row-title">{app.company}</span>
                  <span className="job-row-company">{app.title}</span>
                </span>
                <span className="job-row-side">
                  <span className="badge badge-neutral">{statusLabel(app.status)}</span>
                  <span className="job-row-meta">{app.next_action_date ? `下一步 ${app.next_action_date.slice(0, 10)}` : ""}</span>
                </span>
              </button>
            ))}
            {!applications.length && <div className="empty-state"><span>没有匹配的申请。</span></div>}
          </div>
        </section>
      )}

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

export default function Page() {
  return <Pipeline />;
}
