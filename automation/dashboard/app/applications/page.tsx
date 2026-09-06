"use client";

// 投递：全部 / 需要我处理 / 准备中 / 已投递 / 后续进展。列表 + 时间线详情。
// 状态来自展示映射层；未发生的事件不点亮。

import Link from "next/link";
import { useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { displayFor } from "@/app/lib/display";
import { DEMO_JOB_BY_ID } from "@/app/lib/demo/data";
import { Card, EmptyState, StatusPill } from "@/app/components/ui";

const TABS = ["全部", "需要我处理", "准备中", "已投递", "后续进展"] as const;

export default function ApplicationsPage() {
  const demo = useDemo();
  const [tab, setTab] = useState<(typeof TABS)[number]>("全部");

  const apps = demo.listApplications();
  const filtered = apps.filter((app) => {
    switch (tab) {
      case "需要我处理":
        return ["reviewing", "login_required", "missing_facts", "interrupted", "site_unavailable", "submission_unknown"].includes(app.status);
      case "准备中":
        return ["conditions", "materials", "filling", "missing_facts", "login_required", "interrupted", "site_unavailable", "manual_only"].includes(app.status);
      case "已投递":
        return ["submitted", "user_confirmed"].includes(app.status);
      case "后续进展":
        return app.status === "user_confirmed"; // 演示数据中后续进展由用户录入（见申请详情）
      default:
        return true;
    }
  });

  const needsAttention = apps.filter((a) => ["reviewing", "submission_unknown", "login_required", "missing_facts", "interrupted", "site_unavailable"].includes(a.status)).length;

  return (
    <main className="page">
      <h1 className="page-h1">投递</h1>
      <p className="page-sub">申请进行到哪一步、下一步做什么，都在这里。</p>

      <div role="tablist" aria-label="投递分类" style={{ display: "flex", gap: 8, margin: "16px 0 14px", overflowX: "auto", paddingBottom: 4 }}>
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t}
            className={`pill ${tab === t ? "pill-accent" : "pill-neutral"}`}
            style={{ cursor: "pointer", border: "none", minHeight: 36, fontSize: 13.5 }}
            onClick={() => setTab(t)}>
            {t}{t === "需要我处理" && needsAttention > 0 ? ` · ${needsAttention}` : ""}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="📮"
            title={tab === "全部" ? "还没有申请记录" : `「${tab}」暂时没有内容`}
            actions={<Link className="btn btn-primary" href="/jobs">去找岗位</Link>}
          >
            {tab === "全部"
              ? "找到合适岗位后点「准备这份申请」，进度会出现在这里。"
              : "换一个分类看看，或继续准备新的申请。"}
          </EmptyState>
        </div>
      ) : (
        <div style={{ display: "grid", gap: 12 }}>
          {filtered.map((app) => {
            const job = DEMO_JOB_BY_ID.get(app.jobId);
            if (!job) return null;
            const d = displayFor(app.status, { missingFacts: app.missingFacts, hasMaterial: Boolean(app.material), receipt: app.submission?.receipt ?? null });
            return (
              <Card key={app.id} onClick={() => { window.location.href = `/applications/${app.id}`; }}
                ariaLabel={`查看 ${job.company} ${job.title} 申请`}>
                <div style={{ display: "flex", gap: 14 }}>
                  <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">
                      {job.title}
                      <StatusPill tone={d.tone}>{d.label}</StatusPill>
                    </div>
                    <div className="row-sub">{job.company} · {job.location}</div>
                    <div className="job-meta">
                      <span>更新于 {app.updatedAt}</span>
                      {d.nextAction && <span>下一步：{d.nextAction.label}</span>}
                    </div>
                  </div>
                  <div className="row-side"><span aria-hidden>›</span></div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </main>
  );
}
