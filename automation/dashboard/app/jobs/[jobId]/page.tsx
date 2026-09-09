"use client";

// 岗位详情：公司与岗位 → 条件 → 为什么适合/待确认 → 工作内容 → 任职要求 → 来源与时间。
// 底部一个主操作（准备这份申请 / 准备简历 / 继续准备 / 检查申请 / 核实结果 / 查看简历），旁边收藏。
// 真实模式：先读公开事实（公开接口），私人数据可选叠加——私人 404 不影响浏览（R04）。

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowLeft20Regular, Heart20Filled, Heart20Regular, Open20Regular } from "@fluentui/react-icons";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_JOB_BY_ID } from "@/app/lib/demo/data";
import { displayFor, matchDisplay } from "@/app/lib/display";
import { api } from "@/app/lib/api";
import { CtaBar, DemoBadge, EmptyState, StatusPill } from "@/app/components/ui";

interface PublicJob {
  job_id: string; company: string; title: string; location: string;
  work_mode: string; category: string; salary_raw: string;
  posted_date: string; deadline_raw: string; deadline_date: string;
  first_seen_at: string; last_detail_at: string; jd_text: string; state: string;
  sources: { provider: string; url: string }[];
}

export default function JobDetailPage() {
  const params = useParams<{ jobId: string }>();
  const demo = useDemo();
  const jobId = params?.jobId ?? "";
  const demoJob = demo.mode === "demo" ? DEMO_JOB_BY_ID.get(jobId) : undefined;
  const isReal = demo.mode === "real";

  return isReal
    ? <RealDetail jobId={jobId} />
    : <DemoDetail jobId={jobId} demoJob={demoJob} />;
}

function BackLink({ fallback }: { fallback: string }) {
  return (
    <button className="text-btn" style={{ marginLeft: -8 }} onClick={() => { if (window.history.length > 1) window.history.back(); else window.location.href = fallback; }}>
      <ArrowLeft20Regular aria-hidden style={{ verticalAlign: "-4px" }} /> 返回
    </button>
  );
}

function RealDetail({ jobId }: { jobId: string }) {
  const demo = useDemo();
  const [job, setJob] = useState<PublicJob | null>(null);
  const [error, setError] = useState("");
  // 私人叠加可选：404（公开模式/未登录语境）不阻塞公开浏览（R04）
  const [decision, setDecision] = useState<{ favorite: number } | null>(null);
  const [privateAvailable, setPrivateAvailable] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    api.job(jobId)
      .then((data) => { if (active) setJob(data as unknown as PublicJob); })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : "暂时无法加载岗位"); });
    api.privateJob(jobId)
      .then((data) => { if (active) { setDecision((data as unknown as { decision: { favorite: number } | null }).decision ?? null); setPrivateAvailable(true); } })
      .catch(() => { /* 私人不可用：只影响收藏叠加 */ });
    return () => { active = false; };
  }, [jobId]);

  const favorited = Boolean(decision?.favorite);

  return (
    <main className="page" style={{ maxWidth: 860 }}>
      <BackLink fallback="/jobs" />
      {error && (
        <div className="notice notice-warn" style={{ marginTop: 12 }} role="status">
          <span aria-hidden>ℹ</span>
          <div className="notice-body"><b>暂时无法更新，以下为上次获取的信息</b>
            <div className="notice-detail">{error}。这不代表岗位已关闭。</div></div>
        </div>
      )}
      {job ? (
        <div className="card" style={{ marginTop: 12 }}>
          <h1 className="page-h1" style={{ fontSize: 24 }}>{job.title}</h1>
          <p className="page-sub">{job.company} · {job.location || "地点未提供"}</p>
          <dl className="fact-grid">
            <div className="fact"><dt>薪资</dt><dd>{job.salary_raw || "薪资未公布"}</dd></div>
            <div className="fact"><dt>状态</dt><dd>{{ open: "在招", expired: "已过期", closed: "已关闭" }[job.state] || "需要核实"}</dd></div>
            <div className="fact"><dt>信息更新时间</dt><dd>{job.last_detail_at?.slice(0, 16) || "未提供"}</dd></div>
            <div className="fact"><dt>首次发现</dt><dd>{job.first_seen_at?.slice(0, 10) || "未提供"}</dd></div>
          </dl>
          {job.jd_text
            ? <div className="jd-text">{job.jd_text}</div>
            : <p className="jd-missing">该来源没有提供完整职位描述。可到原网页查看。</p>}
          <CtaBar>
            <button className="btn btn-secondary" disabled={!privateAvailable || saving} aria-pressed={favorited} onClick={async () => {
              setSaving(true);
              try { await api.setDecision(jobId, { favorite: !favorited }); setDecision({ favorite: favorited ? 0 : 1 }); }
              catch (e) { setError(e instanceof Error ? e.message : "收藏未能保存"); }
              finally { setSaving(false); }
            }}>{favorited ? "取消收藏" : "收藏"}</button>
            <button className="btn btn-secondary" onClick={() => window.open(job.sources?.[0]?.url ?? "", "_blank", "noopener,noreferrer")} disabled={!job.sources?.[0]?.url}>
              打开原网页 <Open20Regular aria-hidden />
            </button>
            <Link className="btn btn-primary" href={`/jobs/${jobId}/prepare`}>
              准备这份申请
            </Link>
          </CtaBar>
          <span className="sr-only">{favorited ? "已收藏" : "未收藏"}</span>
        </div>
      ) : !error ? <div style={{ marginTop: 16 }}><p className="muted">加载中…</p></div> : null}
      <p className="tiny" style={{ marginTop: 12 }}>
        {demo.mode === "real" ? "真实模式：数据来自本机岗位库。" : ""}
      </p>
    </main>
  );
}

function DemoDetail({ demoJob }: { jobId: string; demoJob: ReturnType<typeof DEMO_JOB_BY_ID.get> }) {
  const demo = useDemo();
  const [showWhy, setShowWhy] = useState(false);

  if (!demoJob) {
    return (
      <main className="page" style={{ maxWidth: 720 }}>
        <BackLink fallback="/jobs" />
        <div className="card" style={{ marginTop: 16 }}>
          <EmptyState icon="🔗" title="没有找到这个岗位">
            它可能来自旧版本的演示数据。<button className="text-btn" onClick={() => demo.resetDemo()}>重置演示数据</button>后再试。
          </EmptyState>
        </div>
      </main>
    );
  }

  const job = demoJob;
  const app = demo.getApplicationForJob(job.id);
  const match = matchDisplay(job.match.level);
  const favorited = demo.state.favorites.includes(job.id);
  const stale = Boolean(app?.material && app.material.baseVersion !== demo.state.baseResumeVersion);

  let primaryLabel = "准备这份申请";
  let primaryHref = `/jobs/${job.id}/prepare`;
  if (app) {
    const d = displayFor(app.status, { missingFacts: app.missingFacts, hasMaterial: Boolean(app.material) });
    primaryLabel = d.nextAction?.label ?? "继续准备";
    const kind = d.nextAction?.kind;
    primaryHref = kind === "manual" || kind === "review" || kind === "verify"
      ? `/applications/${app.id}`
      : `/jobs/${job.id}/prepare`;
    if (stale) primaryLabel = "重新生成简历";
  }
  if (!job.fillSupported) {
    // 首次准备与已有申请都给明确动作（R06）
    primaryLabel = app?.material ? (stale ? "重新生成简历" : "查看简历") : "准备简历";
    primaryHref = `/jobs/${job.id}/prepare`;
  }

  const details = [
    ["地点", job.location],
    ["类型", `${job.employmentType} · ${job.workMode}`],
    ["薪资", job.salary ?? "薪资未公布"],
    ["时长", job.duration ?? "未公布"],
    ["截止", job.deadline ?? "未公布"],
  ] as const;

  return (
    <main className="page" style={{ maxWidth: 860 }}>
      <BackLink fallback="/jobs" />
      <p style={{ margin: "10px 0 0" }}><DemoBadge /></p>

      {job.siteDown && (
        <div className="notice notice-warn" style={{ marginTop: 12 }} role="status">
          <span aria-hidden>ℹ</span>
          <div className="notice-body"><b>暂时无法更新，以下为上次获取的信息</b>
            <div className="notice-detail">招聘网站暂时没有响应。这不代表岗位已关闭；稍后会自动重试。</div></div>
        </div>
      )}

      <div className="card" style={{ marginTop: 12 }}>
        <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
          <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
          <div className="row-main">
            <h1 className="page-h1" style={{ fontSize: 24 }}>{job.title}</h1>
            <p className="page-sub">{job.company} · <StatusPill tone={match.tone}>{match.label}</StatusPill></p>
          </div>
        </div>

        <dl className="fact-grid">
          {details.map(([label, value]) => (
            <div className="fact" key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>

        <button className="text-btn" aria-expanded={showWhy} onClick={() => setShowWhy(!showWhy)}>
          {showWhy ? "收起匹配说明" : "为什么推荐 / 有哪些条件待确认"}
        </button>
        {showWhy && (
          <div style={{ marginTop: 8, display: "grid", gap: 10 }}>
            {job.match.reasons.map((r, i) => (
              <div className="card" key={i} style={{ boxShadow: "none", background: "var(--surface-2)" }}>
                <div className="tiny" style={{ fontWeight: 650 }}>岗位要求</div>
                <div style={{ fontSize: 14 }}>{r.requirement}</div>
                <div className="tiny" style={{ fontWeight: 650, marginTop: 8 }}>我的事实</div>
                <div style={{ fontSize: 14 }}>{r.fact}</div>
                <div className="tiny" style={{ fontWeight: 650, marginTop: 8 }}>对应依据</div>
                <div style={{ fontSize: 14 }}>{r.evidence}</div>
              </div>
            ))}
            {job.match.note && <p className="muted">{job.match.note}</p>}
          </div>
        )}

        <hr className="divider" />
        <h3 className="h3" style={{ marginBottom: 8 }}>工作内容</h3>
        <div className="jd-text">{job.workContent}</div>
        <h3 className="h3" style={{ margin: "16px 0 8px" }}>任职要求</h3>
        <div className="jd-text">{job.requirements}</div>

        <p className="tiny" style={{ marginTop: 16 }}>
          来源：{job.sourceName}（演示） · 信息更新于 {job.infoUpdatedAt} · 发布于 {job.postedAt} · 首次发现 {job.firstSeenAt}
        </p>
      </div>

      <CtaBar>
        <button
          className="icon-btn"
          aria-label={favorited ? "取消收藏" : "收藏"}
          aria-pressed={favorited}
          onClick={() => demo.toggleFavorite(job.id)}
        >
          {favorited ? <Heart20Filled style={{ color: "var(--star)" }} aria-hidden /> : <Heart20Regular aria-hidden />}
        </button>
        {job.fillSupported || app?.material ? (
          <Link className="btn btn-primary btn-lg" href={primaryHref}>{primaryLabel}</Link>
        ) : (
          // 仅官网：首次准备简历（进入准备页生成材料，不模拟填写）
          <Link className="btn btn-primary btn-lg" href={primaryHref}>{primaryLabel}</Link>
        )}
        {!job.fillSupported && (
          <button className="btn btn-secondary" onClick={() => alert("演示说明：真实产品会在这里打开公司官网的申请页面（新标签页）。")}>
            去官网完成 <Open20Regular aria-hidden />
          </button>
        )}
      </CtaBar>
    </main>
  );
}
