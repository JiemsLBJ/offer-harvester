"use client";

// 我的简历：基础简历 + 各岗位版本；桌面预览/调整说明对照，手机切换视图。
// 展示企业实际收到的文件名；修改事实 → 基础资料版本 +1，旧岗位版本标记需更新。

import Link from "next/link";
import { useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_JOB_BY_ID, resumePreviewHtml } from "@/app/lib/demo/data";
import { DemoBadge, StatusPill } from "@/app/components/ui";

export default function ResumesPage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealMaterials /> : <DemoResumesPage />;
}

import { RealMaterials } from "@/app/components/consumer-home";
function DemoResumesPage() {
  const demo = useDemo();
  const [view, setView] = useState<"resume" | "notes">("resume");
  const apps = demo.listApplications().filter((a) => a.material);

  return (
    <main className="page" style={{ maxWidth: 980 }}>
      <Link className="text-btn" style={{ marginLeft: -8 }} href="/me">‹ 返回我的</Link>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>我的简历</h1>
      <p className="page-sub">
        基础简历来自你确认过的资料；每个申请使用根据岗位生成的版本。
        <span style={{ marginLeft: 6 }}><DemoBadge /></span>
      </p>

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
          <div>
            <b style={{ fontSize: 15.5 }}>基础简历</b>
            <div className="tiny" style={{ marginTop: 2 }}>基础资料 v{demo.state.baseResumeVersion} · 演示预览</div>
          </div>
          <Link className="btn btn-secondary" href="/me/preferences">修改基础资料</Link>
        </div>
      </div>

      {apps.length === 0 ? (
        <div className="card" style={{ marginTop: 12 }}>
          <p className="muted" style={{ margin: 0 }}>还没有岗位版简历。开始准备一份申请后会出现在这里。</p>
        </div>
      ) : (
        apps.map((app) => {
          const material = app.material!;
          const stale = material.baseVersion < demo.state.baseResumeVersion;
          return (
            <div className="card" key={app.id} style={{ marginTop: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                <b style={{ fontSize: 15.5 }}>{material.filename}</b>
                <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  {stale && <StatusPill tone="warn">{app.submission ? "保留提交时的版本" : "资料已更新，需重新生成"}</StatusPill>}
                  <span className="tiny">v{material.version} · 依据基础 v{material.baseVersion}</span>
                </span>
              </div>
              {/* 手机切换 / 桌面对照 */}
              <div style={{ display: "flex", gap: 8, margin: "10px 0" }} className="mobile-only-toggle">
                <button className={`pill ${view === "resume" ? "pill-accent" : "pill-neutral"}`} style={{ border: "none", cursor: "pointer", minHeight: 36 }} aria-pressed={view === "resume"} onClick={() => setView("resume")}>简历</button>
                <button className={`pill ${view === "notes" ? "pill-accent" : "pill-neutral"}`} style={{ border: "none", cursor: "pointer", minHeight: 36 }} aria-pressed={view === "notes"} onClick={() => setView("notes")}>调整说明</button>
              </div>
              <div className="split split-2">
                <div className={view === "resume" ? "" : "mobile-hide"} style={view === "notes" ? { display: "none" } : undefined}>
                  <div className="resume-preview" style={{ maxHeight: "none" }} dangerouslySetInnerHTML={{ __html: resumePreviewHtml(material.snapshot, DEMO_JOB_BY_ID.get(app.jobId)?.title) }} aria-label="简历预览（生成时的资料快照）" />
                </div>
                <div className={view === "notes" ? "" : "mobile-hide"} style={view === "resume" ? { display: "none" } : undefined}>
                  <b style={{ fontSize: 14 }}>与基础简历的差异</b>
                  <ul className="delta-list" style={{ marginTop: 8 }}>
                    {material.adjustments.map((a, i) => (
                      <li key={i}>
                        <span className={`delta-tag delta-tag-${a.kind}`}>
                          {{ reorder: "顺序", polish: "表达", fact: "事实" }[a.kind]}
                        </span>
                        <span>{a.text}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="tiny" style={{ marginTop: 10 }}>
                    生成时间 {material.generatedAt}。标注「事实」的改动全部来自你确认过的资料。
                  </p>
                  <Link className="text-btn" href={`/applications/${app.id}`}>查看使用这份简历的申请 →</Link>
                </div>
              </div>
            </div>
          );
        })
      )}

      <div className="card" style={{ marginTop: 14 }}>
        <b style={{ fontSize: 14.5 }}>修改资料后会怎样？</b>
        <p className="muted" style={{ margin: "6px 0 0" }}>
          更新事实会提升基础资料版本；未提交的申请需重新生成并检查。
          已有提交记录的申请保留当时的材料，不会再次提交。
        </p>
      </div>
      <style>{`
        @media (min-width: 1024px) { .mobile-only-toggle { display: none; } .mobile-hide { display: block !important; } }
      `}</style>
    </main>
  );
}
