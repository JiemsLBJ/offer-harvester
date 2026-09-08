"use client";

import { Button, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "@/app/lib/api";
import { HEALTH_LABELS, portalLabel } from "@/app/lib/format";
import { PrivateTabs } from "@/app/components/shell";
import { TaskList, useDashboard } from "@/app/components/dashboard-shared";

function Sources() {
  const { payload, tasks, error, busy, load, call } = useDashboard();
  const [keyword, setKeyword] = useState("数据分析");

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

  const groups = [
    { key: "platform", title: "通用招聘平台", note: "聚合平台与综合招聘网站" },
    { key: "company", title: "重点公司招聘官网", note: "数据、AI、量化与研究岗位官网" },
    { key: "history", title: "历史补充来源", note: "保留用于去重和岗位评估，不等于持续抓取" },
  ];

  return (
    <main className="page-wrap">
      <PrivateTabs />
      <h1 className="page-title">来源监控</h1>
      <p className="page-sub">来源刷新运行真实同步管线：列表每次可重读；已缓存详情的旧岗位默认不再重抓。</p>

      <TaskList tasks={tasks} />

      <div className="panel" style={{ padding: "12px 16px", marginBottom: 16, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13.5 }}>刷新来源（后台任务）：</span>
        <Input value={keyword} onChange={(_, d) => setKeyword(d.value)} style={{ maxWidth: 200 }} aria-label="刷新关键词" />
        {["tencent", "shixiseng", "hotjob"].map((source) => (
          <Button
            key={source}
            size="small"
            disabled={busy}
            onClick={() => void call(() => api.submitTask("refresh_source", { source, keyword, location: "上海" }))}
          >
            刷新 {portalLabel(source)}
          </Button>
        ))}
        <span className="source-tag">字节/小红书/B站等浏览器来源仍用 python -m apply_bot.discover 按需运行</span>
      </div>

      <section className="metric-strip">
        <span className="metric"><span>主来源</span><strong>{payload.source_summary.primary}</strong><small>日常自动同步</small></span>
        <span className="metric"><span>已启用</span><strong>{payload.source_summary.enabled}</strong><small>含按需浏览器来源</small></span>
        <span className="metric"><span>需检查</span><strong>{payload.source_summary.warnings}</strong><small>最近一次运行异常</small></span>
        <span className="metric"><span>岗位目录</span><strong>{payload.source_summary.tracked_jobs}</strong><small>全部来源合计</small></span>
      </section>

      {groups.map((group) => {
        const items = payload.sources.filter((source) => (source.category || "history") === group.key);
        if (!items.length) return null;
        return (
          <section key={group.key} style={{ marginBottom: 18 }}>
            <div className="panel-heading"><div><h2>{group.title}</h2><p>{group.note}</p></div><span className="source-tag">{items.length} 个来源</span></div>
            <div className="job-list panel">
              {items.map((source) => (
                <div className="job-row" key={source.portal} style={{ cursor: "default" }}>
                  <span className="job-logo" aria-hidden>{source.name.slice(0, 1)}</span>
                  <span className="job-row-main">
                    <span className="job-row-title">{source.name}</span>
                    <span className="job-row-company">{source.mode} · {source.cadence}</span>
                    <span className="job-row-meta">
                      <span>已入库 {source.seen_count}</span>
                      {source.last_run && (
                        <span>
                          最近运行 {source.last_run.finished_at?.slice(0, 16)}
                          {`：读 ${source.last_run.discovered_count} 新 ${source.last_run.new_count}`}
                        </span>
                      )}
                      {source.last_run?.details && (
                        <span>
                          详情请求 {source.last_run.details.detail_requests ?? 0} / 缓存命中 {source.last_run.details.detail_cache_hits ?? 0}
                          {source.last_run.details.failures ? ` / 失败 ${source.last_run.details.failures}` : ""}
                          {source.last_run.details.truncated ? " / 已截断" : ""}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="job-row-side">
                    <span className={`badge badge-${source.health === "success" ? "open" : source.health === "error" ? "failed" : "neutral"}`}>
                      {HEALTH_LABELS[source.health] || source.health}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        );
      })}

      <section className="panel">
        <div className="panel-heading"><div><h2>最近抓取运行</h2><p>展开可核对每一次的列表/详情请求计数与岗位链接</p></div></div>
        <div className="job-list">
          {payload.source_runs.slice(0, 12).map((run) => (
            <details key={run.id} className="job-row" style={{ display: "block" }}>
              <summary style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "center" }}>
                <span className={`badge badge-${run.status === "success" ? "open" : run.status === "error" ? "failed" : "expired"}`}>{run.status}</span>
                <strong>{portalLabel(run.portal)}</strong>
                <span className="job-row-company">{run.keyword || "未指定关键词"} · {run.location || "全部地点"}</span>
                <span className="source-tag">读 {run.discovered_count} · 新 {run.new_count}</span>
                <time style={{ color: "var(--text-faint)", fontSize: 12 }}>{run.finished_at?.slice(0, 16)}</time>
              </summary>
              <div style={{ padding: "8px 4px", fontSize: 13, color: "var(--text-muted)" }}>
                <p style={{ margin: "4px 0" }}>
                  列表请求 {run.details?.list_requests ?? "—"} · 详情请求 {run.details?.detail_requests ?? "—"} ·
                  缓存命中 {run.details?.detail_cache_hits ?? "—"} · 更新 {run.details?.updated ?? "—"} ·
                  未变化 {run.details?.unchanged ?? "—"} · 疑似重复 {run.details?.suspected_duplicates ?? "—"}
                  {run.details?.partial ? " · 部分完成" : ""}{run.details?.truncated ? " · 已截断" : ""}
                </p>
                {run.message && <p style={{ margin: "4px 0" }}>{run.message}</p>}
                {(run.details?.jobs || []).slice(0, 30).map((job) => (
                  <a key={job.url} href={job.url} target="_blank" rel="noreferrer noopener nofollow" style={{ display: "block", padding: "2px 0" }}>
                    {job.company} — {job.title}
                  </a>
                ))}
                {(run.details?.errors || []).map((message, index) => (
                  <p key={index} style={{ margin: "4px 0", color: "var(--danger)" }}>! {message}</p>
                ))}
              </div>
            </details>
          ))}
          {!payload.source_runs.length && <div className="empty-state"><span>还没有抓取运行记录。刷新一个来源后这里会出现真实结果。</span></div>}
        </div>
      </section>
    </main>
  );
}

export default function Page() {
  return <Sources />;
}
