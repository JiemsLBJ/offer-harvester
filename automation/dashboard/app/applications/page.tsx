"use client";

// 投递：全部 / 需要我处理 / 准备中 / 已投递 / 后续进展。
// 演示模式读取演示状态；真实模式读取本机真实申请（/api/dashboard），互不混用（R03）。

import Link from "next/link";
import { useEffect, useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { displayFor } from "@/app/lib/display";
import { DEMO_JOB_BY_ID } from "@/app/lib/demo/data";
import { Card, EmptyState, StatusPill } from "@/app/components/ui";
import { api } from "@/app/lib/api";

const TABS = ["全部", "需要我处理", "准备中", "已投递", "后续进展"] as const;

interface RealApp {
  id: string; company: string; title: string; status: string; portal: string;
  next_action: string; next_action_date: string; updated_at: string; url: string;
}

export default function ApplicationsPage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealApplications /> : <DemoApplicationsPage />;
}

import { RealApplications } from "@/app/components/consumer-home";
function DemoApplicationsPage() {
  const demo = useDemo();
  const [tab, setTab] = useState<(typeof TABS)[number]>("全部");

  // ---- 真实模式：本机真实申请（与演示完全隔离）----
  const [realApps, setRealApps] = useState<RealApp[] | null>(null);
  const [realError, setRealError] = useState("");
  useEffect(() => {
    if (demo.mode !== "real") return;
    let active = true;
    setRealError("");
    api.dashboard()
      .then((data) => { if (active) setRealApps(data.applications ?? []); })
      .catch(() => { if (active) setRealError("暂时无法连接本机数据服务，真实申请记录暂不可用。"); });
    return () => { active = false; };
  }, [demo.mode]);

  const demoApps = demo.listApplications();
  const demoFiltered = demoApps.filter((app) => {
    switch (tab) {
      case "需要我处理":
        return ["reviewing", "login_required", "missing_facts", "interrupted", "site_unavailable", "submission_unknown"].includes(app.status);
      case "准备中":
        return ["conditions", "materials", "filling", "missing_facts", "login_required", "interrupted", "site_unavailable", "manual_only"].includes(app.status);
      case "已投递":
        return ["submitted", "user_confirmed"].includes(app.status);
      case "后续进展":
        return false; // 人工核实投递不代表收到雇主后续进展。
      default:
        return true;
    }
  });

  const realFiltered = (realApps ?? []).filter((app) => {
    switch (tab) {
      case "需要我处理": return ["filled", "blocked", "submission_unknown"].includes(app.status);
      case "准备中": return ["discovered", "drafted", "cancelled"].includes(app.status);
      case "已投递": return ["applied"].includes(app.status);
      case "后续进展": return ["interview", "offer", "hired", "rejected", "no_response", "offer_declined", "withdrawn"].includes(app.status);
      default: return true;
    }
  });

  const needsAttention = demo.mode === "demo"
    ? demoApps.filter((a) => ["reviewing", "submission_unknown", "login_required", "missing_facts", "interrupted", "site_unavailable"].includes(a.status)).length
    : (realApps && tab === "需要我处理" ? realApps.filter((x) => ["filled", "blocked", "submission_unknown"].includes(x.status)).length : 0);

  return (
    <main className="page">
      <h1 className="page-h1">投递</h1>
      <p className="page-sub">
        {demo.mode === "demo"
          ? "申请进行到哪一步、下一步做什么，都在这里。（演示数据）"
          : "正在查看本机真实申请记录。"}
      </p>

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

      {demo.mode === "real" && (
        realError ? (
          <div className="notice notice-danger" role="alert"><span aria-hidden>⚠</span>
            <div className="notice-body"><b>暂时无法加载真实申请</b>
              <div className="notice-detail">{realError}</div></div>
          </div>
        ) : realApps === null ? (
          <p className="muted">加载中…</p>
        ) : realFiltered.length === 0 ? (
          <div className="card">
            <EmptyState icon="📮" title={`「${tab}」暂无真实申请`}
              actions={<Link className="btn btn-secondary" href="/dashboard">打开真实投递看板</Link>}>
              真实申请来自本机自动化记录；也可以在真实看板中手动登记。
            </EmptyState>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {realFiltered.map((app) => (
              <Card key={app.id} onClick={() => { window.location.href = "/dashboard"; }} ariaLabel={`查看 ${app.company} ${app.title}`}>
                <div style={{ display: "flex", gap: 14 }}>
                  <span className="logo-badge" aria-hidden>{app.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">{app.title}<StatusPill tone="neutral">{app.status}</StatusPill></div>
                    <div className="row-sub">{app.company} · {app.portal}</div>
                    <div className="job-meta"><span>更新于 {app.updated_at}</span>{app.next_action && <span>下一步：{app.next_action}</span>}</div>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {demo.mode === "demo" && (
        demoFiltered.length === 0 ? (
          <div className="card">
            <EmptyState icon="📮" title={tab === "全部" ? "还没有申请记录" : `「${tab}」暂时没有内容`}
              actions={<Link className="btn btn-primary" href="/jobs">去找岗位</Link>}>
              {tab === "全部" ? "找到合适岗位后点「准备这份申请」，进度会出现在这里。" : "换一个分类看看，或继续准备新的申请。"}
            </EmptyState>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {demoFiltered.map((app) => {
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
        )
      )}
    </main>
  );
}
