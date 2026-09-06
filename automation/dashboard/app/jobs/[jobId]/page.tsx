"use client";

// 岗位详情：公司与岗位 → 条件 → 为什么适合/待确认 → 工作内容 → 任职要求 → 来源与时间。
// 底部一个主操作（准备这份申请 / 继续准备 / 检查申请 / 核实结果 / 查看记录），旁边收藏。
// 抓取中断显示"暂时无法更新，以下为上次获取的信息"，不宣称关闭。

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft20Regular, Heart20Filled, Heart20Regular, Open20Regular } from "@fluentui/react-icons";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_JOB_BY_ID } from "@/app/lib/demo/data";
import { displayFor, matchDisplay } from "@/app/lib/display";
import { CtaBar, DemoBadge, EmptyState, StatusPill } from "@/app/components/ui";

export default function JobDetailPage() {
  const params = useParams<{ jobId: string }>();
  const router = useRouter();
  const demo = useDemo();
  const jobId = params?.jobId ?? "";
  const job = DEMO_JOB_BY_ID.get(jobId);
  const [showWhy, setShowWhy] = useState(false);
  const [realDetail, setRealDetail] = useState<{ title: string; company: string; location: string; salary_raw: string; jd_text: string; state: string; first_seen_at: string; last_detail_at: string; sources: { provider: string; url: string }[] } | null>(null);
  const [realError, setRealError] = useState("");
  const isReal = demo.mode === "real" || new URLSearchParams(typeof window !== "undefined" ? window.location.search : "").get("mode") === "real";

  useEffect(() => {
    if (!isReal || !jobId) return;
    fetch(`http://127.0.0.1:8765/api/private/jobs/${jobId}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setRealDetail(await r.json());
      })
      .catch(() => setRealError("暂时无法加载岗位详情"));
  }, [isReal, jobId]);

  if (isReal) {
    return (
      <main className="page" style={{ maxWidth: 860 }}>
        <BackLink />
        {realError && (
          <div className="notice notice-danger" role="alert"><span aria-hidden>⚠</span>
            <div className="notice-body"><b>暂时无法更新</b>
              <div className="notice-detail">{realError}。本机岗位库中的记录仍在，可稍后重试。</div></div></div>
        )}
        {realDetail ? (
          <div className="card" style={{ marginTop: 12 }}>
            <h1 className="page-h1" style={{ fontSize: 24 }}>{realDetail.title}</h1>
            <p className="page-sub">{realDetail.company} · {realDetail.location || "地点未提供"}</p>
            <div className="fact-grid">
              <div className="fact"><dt>薪资</dt><dd>{realDetail.salary_raw || "薪资未公布"}</dd></div>
              <div className="fact"><dt>状态</dt><dd>{realDetail.state === "open" ? "在招" : realDetail.state === "expired" ? "已过期" : "已关闭"}</dd></div>
              <div className="fact"><dt>信息更新时间</dt><dd>{realDetail.last_detail_at?.slice(0, 16) || "未提供"}</dd></div>
            </div>
            {realDetail.jd_text
              ? <div className="jd-text">{realDetail.jd_text}</div>
              : <p className="jd-missing">该来源没有提供完整职位描述。可到原网页查看。</p>}
            <CtaBar>
              <button className="btn btn-secondary" onClick={() => window.open(realDetail.sources?.[0]?.url ?? "", "_blank", "noopener,noreferrer")} disabled={!realDetail.sources?.[0]?.url}>
                打开原网页 <Open20Regular aria-hidden />
              </button>
              <button className="btn btn-primary" onClick={() => alert("演示说明：准备流程将在下一阶段（D2）接入真实任务。当前可在本机使用命令行流程。")}>准备这份申请</button>
            </CtaBar>
          </div>
        ) : !realError ? <p className="muted">加载中…</p> : null}
      </main>
    );
  }

  if (!job) {
    return (
      <main className="page" style={{ maxWidth: 720 }}>
        <BackLink />
        <div className="card" style={{ marginTop: 16 }}>
          <EmptyState icon="🔗" title="没有找到这个岗位">
            它可能来自旧版本的演示数据。<button className="text-btn" onClick={() => demo.resetDemo()}>重置演示数据</button>后再试。
          </EmptyState>
        </div>
      </main>
    );
  }

  const app = demo.getApplicationForJob(job.id);
  const match = matchDisplay(job.match.level);
  const favorited = demo.state.favorites.includes(job.id);

  let primaryLabel = "准备这份申请";
  let primaryHref = `/jobs/${job.id}/prepare`;
  if (app) {
    const d = displayFor(app.status, { missingFacts: app.missingFacts, hasMaterial: Boolean(app.material) });
    primaryLabel = d.nextAction?.label ?? "继续准备";
    if (d.nextAction?.kind === "review") primaryHref = `/applications/${app.id}`;
    if (d.nextAction?.kind === "verify") primaryHref = `/applications/${app.id}`;
    if (d.nextAction?.kind === "manual") primaryHref = `/applications/${app.id}`;
  }
  if (!job.fillSupported) primaryLabel = app ? "查看简历" : "准备简历";

  const details = [
    ["地点", job.location],
    ["类型", `${job.employmentType} · ${job.workMode}`],
    ["薪资", job.salary ?? "薪资未公布"],
    ["时长", job.duration ?? "未公布"],
    ["截止", job.deadline ?? "未公布"],
  ] as const;

  return (
    <main className="page" style={{ maxWidth: 860 }}>
      <BackLink />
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
        {job.fillSupported ? (
          <Link className="btn btn-primary btn-lg" href={primaryHref}>{primaryLabel}</Link>
        ) : (
          <button className="btn btn-primary btn-lg" onClick={() => { if (app) router.push(`/applications/${app.id}`); }}>
            {primaryLabel}
          </button>
        )}
        {!job.fillSupported && (
          <button className="btn btn-secondary" onClick={() => alert("演示说明：真实产品中这里会打开公司官网的申请页面（新标签页）。")}>
            去官网完成 <Open20Regular aria-hidden />
          </button>
        )}
      </CtaBar>
    </main>
  );
}

function BackLink() {
  return (
    <button className="text-btn" style={{ marginLeft: -8 }} onClick={() => { if (window.history.length > 1) window.history.back(); else window.location.href = "/jobs"; }}>
      <ArrowLeft20Regular aria-hidden style={{ verticalAlign: "-4px" }} /> 返回
    </button>
  );
}
