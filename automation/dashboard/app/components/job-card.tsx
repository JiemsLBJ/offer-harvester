"use client";

// 岗位卡片：岗位名 → 公司 → 地点/类型 → 薪资原文 → 两项最有用的匹配理由 → 来源与时间。

import Link from "next/link";
import { Heart20Filled, Heart20Regular } from "@fluentui/react-icons";
import type { DemoJob } from "@/app/lib/demo/data";
import { matchDisplay } from "@/app/lib/display";
import { useDemo } from "@/app/lib/demo/store";
import { StatusPill } from "./ui";

export function JobCard({ job, compact = false }: { job: DemoJob; compact?: boolean }) {
  const demo = useDemo();
  const favorited = demo.state.favorites.includes(job.id);
  const match = matchDisplay(job.match.level);
  const reasons = job.match.reasons.slice(0, 2);

  return (
    <div className="card card-press" style={{ position: "relative" }}>
      <Link href={`/jobs/${job.id}`} aria-label={`查看 ${job.company} ${job.title} 详情`}
        style={{ position: "absolute", inset: 0, borderRadius: "inherit", zIndex: 1 }} aria-hidden tabIndex={-1} />
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
        <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
        <div className="row-main">
          <div className="row-title">
            <span style={{ color: "var(--text)" }}>{job.title}</span>
            <StatusPill tone={match.tone}>{match.label}</StatusPill>
            {job.siteDown && <StatusPill tone="warn">信息更新中断</StatusPill>}
          </div>
          <div className="row-sub">{job.company} · {job.location} · {job.employmentType}</div>
          <div className="job-meta">
            <span className="salary">{job.salary ?? "薪资未公布"}</span>
            {job.daysPerWeek && <span>{job.daysPerWeek}</span>}
            {job.duration && <span>{job.duration}</span>}
          </div>
          {!compact && reasons.length > 0 && (
            <ul className="match-reasons">
              {reasons.map((r, i) => (
                <li key={i}><span aria-hidden>·</span><span>{r.requirement.split("；")[0]}；{r.fact.includes("还没有") ? r.fact : "与你的资料对应"}</span></li>
              ))}
            </ul>
          )}
          <div className="tiny" style={{ marginTop: 8 }}>
            {job.sourceName} · 信息更新于 {job.infoUpdatedAt}{job.postedAt ? ` · 发布于 ${job.postedAt}` : ""}
          </div>
        </div>
        <div className="row-side" style={{ zIndex: 2, position: "relative" }}>
          <button
            className="icon-btn"
            aria-label={favorited ? `取消收藏 ${job.company} ${job.title}` : `收藏 ${job.company} ${job.title}`}
            aria-pressed={favorited}
            onClick={(e) => { e.preventDefault(); demo.toggleFavorite(job.id); }}
          >
            {favorited
              ? <Heart20Filled style={{ color: "var(--star)" }} aria-hidden />
              : <Heart20Regular aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}
