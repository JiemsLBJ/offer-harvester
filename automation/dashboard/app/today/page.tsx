"use client";

// 今天：最重要的一项待办 → 其他待办 → 2–3 个推荐岗位。
// 优先级：结果待核实 → 临近可靠截止日 → 等你检查 → 缺资料/需登录 → 推荐岗位。

import Link from "next/link";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useDemo } from "@/app/lib/demo/store";
import { displayFor } from "@/app/lib/display";
import { DEMO_JOBS } from "@/app/lib/demo/data";
import { JobCard } from "@/app/components/job-card";
import { Card, CtaBar, EmptyState, Section, StatusPill } from "@/app/components/ui";

export default function TodayPage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealToday /> : <DemoTodayPage />;
}

import { RealToday } from "@/app/components/consumer-home";
function DemoTodayPage() {
  const router = useRouter();
  const demo = useDemo();

  // 等 localStorage 加载完成再判断引导，避免刷新被误送回引导（R07）
  const shouldOnboard = demo.mode === "demo" && demo.ready && !demo.state.onboarded;
  useEffect(() => {
    if (shouldOnboard) router.replace("/onboarding");
  }, [shouldOnboard, router]);

  if (demo.mode !== "demo") {
    return (
      <main className="page">
        <h1 className="page-h1">今天</h1>
        <p className="page-sub">真实模式：此处将展示你真实申请的下一步（下一阶段接入）。</p>
        <Section title="找工作" subtitle="真实岗位浏览已经可用">
          <div className="card"><Link className="text-btn" href="/jobs">去看看岗位 →</Link></div>
        </Section>
      </main>
    );
  }

  if (!demo.ready) {
    return <main className="page"><p className="muted">加载中…</p></main>;
  }

  const apps = demo.listApplications();

  const urgent = apps.filter((a) => a.status === "submission_unknown" && !a.submission?.confirmedByUserAt);
  const reviewing = apps.filter((a) => a.status === "reviewing");
  const actionNeeded = apps.filter((a) => ["login_required", "missing_facts", "interrupted", "site_unavailable"].includes(a.status));
  const closingSoon = DEMO_JOBS.filter((j) => {
    if (!j.deadline) return false;
    if (demo.state.favorites.includes(j.id)) return false;
    const days = Math.ceil((new Date(j.deadline).getTime() - new Date("2026-09-06").getTime()) / 86400000);
    return days >= 0 && days <= 7;
  });

  const topTodo =
    urgent[0] ? { kind: "urgent" as const, app: urgent[0] }
      : reviewing[0] ? { kind: "review" as const, app: reviewing[0] }
        : actionNeeded[0] ? { kind: "action" as const, app: actionNeeded[0] }
          : null;

  const recommended = DEMO_JOBS.filter((job) => {
    if (demo.getApplicationForJob(job.id)) return false;
    const city = demo.state.prefs.city;
    if (city && city !== "不确定，先看看" && job.location !== city) return false;
    return true;
  }).slice(0, 3);

  const otherTodos = [
    ...urgent.slice(1).map((a) => ({ app: a, text: "提交结果需要核实" })),
    ...reviewing.slice(1).map((a) => ({ app: a, text: "等你检查后提交" })),
    ...actionNeeded.map((a) => ({ app: a, text: displayFor(a.status, { missingFacts: a.missingFacts }).label })),
    ...closingSoon.map((job) => ({ app: null, text: `即将截止：${job.company} ${job.title} 将在 ${job.deadline} 截止` })),
  ];

  return (
    <main className="page">
      <h1 className="page-h1">今天</h1>
      <p className="page-sub">找到适合你的工作，接下来一步步交给我们。</p>

      {!topTodo && apps.length === 0 && (
        <div className="card" style={{ marginTop: 20 }}>
          <EmptyState
            icon="🧭"
            title={demo.state.onboarded ? "今天没有需要处理的申请" : "选一下想找的工作，我们从这里开始"}
            actions={(
              <>
                <Link className="btn btn-primary" href="/jobs">看看合适岗位</Link>
                <Link className="btn btn-secondary" href="/me">完善我的资料</Link>
              </>
            )}
          >
            收藏或准备一份申请后，这里会告诉你下一步做什么。
          </EmptyState>
        </div>
      )}

      {topTodo && (
        <Section title="现在需要你" subtitle="这是当前最重要的一件事">
          {topTodo.kind === "urgent" && (() => {
            const job = DEMO_JOBS.find((j) => j.id === topTodo.app!.jobId)!;
            const d = displayFor(topTodo.app!.status);
            return (
              <Card>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                  <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">有 1 份申请，提交结果还需要确认</div>
                    <div className="row-sub">{job.company} · {job.title} —— 简历与申请表都已准备好，但提交后没有收到明确回执。</div>
                    <div style={{ marginTop: 8 }}><StatusPill tone="warn">{d.label}</StatusPill></div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
                  <Link className="btn btn-primary" href={`/applications/${topTodo.app!.id}`}>去核实结果</Link>
                  <Link className="btn btn-ghost" href="/applications">查看全部投递</Link>
                </div>
              </Card>
            );
          })()}
          {topTodo.kind === "review" && (() => {
            const job = DEMO_JOBS.find((j) => j.id === topTodo.app!.jobId)!;
            return (
              <Card>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                  <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">有 1 份申请，等你检查</div>
                    <div className="row-sub">{job.company} · {job.title} —— 简历已生成并上传，申请表已填写完成，还没提交。</div>
                    <div style={{ marginTop: 8 }}><StatusPill tone="accent">等你检查后提交</StatusPill></div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
                  <Link className="btn btn-primary" href={`/applications/${topTodo.app!.id}`}>检查这份申请</Link>
                  <Link className="btn btn-ghost" href="/applications">查看全部投递</Link>
                </div>
              </Card>
            );
          })()}
          {topTodo.kind === "action" && (() => {
            const job = DEMO_JOBS.find((j) => j.id === topTodo.app!.jobId)!;
            const d = displayFor(topTodo.app!.status, { missingFacts: topTodo.app!.missingFacts });
            return (
              <Card>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                  <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">{d.label}</div>
                    <div className="row-sub">{job.company} · {job.title} —— {d.blocking.join("；") || "需要你处理后才能继续"}。</div>
                    <div style={{ marginTop: 8 }}><StatusPill tone="warn">{d.label}</StatusPill></div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
                  <Link className="btn btn-primary" href={`/applications/${topTodo.app!.id}`}>继续处理</Link>
                </div>
              </Card>
            );
          })()}
        </Section>
      )}

      {otherTodos.length > 0 && (
        <Section title="其他事项">
          <div className="card" style={{ padding: "4px 0" }}>
            <div className="row-list">
              {otherTodos.slice(0, 5).map((item, i) => (
                <Link className="row" key={i} href={item.app ? `/applications/${item.app.id}` : "/jobs"}>
                  <span className="row-main">
                    <span className="row-title" style={{ fontSize: 14.5 }}>{item.text}</span>
                  </span>
                  <span aria-hidden>›</span>
                </Link>
              ))}
            </div>
          </div>
        </Section>
      )}

      <Section title="合适岗位" subtitle={demo.state.onboarded ? `符合你选择的方向（${demo.state.prefs.field}）与城市（${demo.state.prefs.city}）` : "先浏览，随时可以补充偏好"}>
        <div style={{ display: "grid", gap: 12 }}>
          {recommended.map((job) => <JobCard key={job.id} job={job} compact />)}
          {!recommended.length && (
            <div className="card"><span className="muted">暂时没有新的推荐。去<Link href="/jobs">找工作</Link>看看全部岗位。</span></div>
          )}
        </div>
      </Section>

      {!topTodo && <CtaBar><Link className="btn btn-primary btn-lg" href="/jobs">看看合适岗位</Link></CtaBar>}
    </main>
  );
}
