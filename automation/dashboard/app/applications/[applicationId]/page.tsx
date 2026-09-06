"use client";

// 申请详情：状态与下一步 → 检查并提交（最关键的一屏）→ 材料 → 事件时间线。
// 检查页先展示公司/岗位/站点/附件文件名/表单核对/待处理问题；
// 提交确认绑定本申请与当前材料版本，单次使用；演示回执明确标注。

import Link from "next/link";
import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useDemo } from "@/app/lib/demo/store";
import { displayFor } from "@/app/lib/display";
import { DEMO_JOB_BY_ID, resumePreviewHtml } from "@/app/lib/demo/data";
import { ActivityLine, CtaBar, DemoBadge, EmptyState, Notice, Sheet, StatusPill } from "@/app/components/ui";

export default function ApplicationDetailPage() {
  const params = useParams<{ applicationId: string }>();
  const demo = useDemo();
  const router = useRouter();
  const appId = params?.applicationId ?? "";
  const app = demo.getApplication(appId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifyNote, setVerifyNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);

  if (!app) {
    return (
      <main className="page" style={{ maxWidth: 680 }}>
        <div className="card">
          <EmptyState icon="📮" title="没有找到这份申请"
            actions={<Link className="btn btn-primary" href="/applications">回到投递列表</Link>}>
            它可能来自旧版本的演示数据。
          </EmptyState>
        </div>
      </main>
    );
  }

  const job = DEMO_JOB_BY_ID.get(app.jobId)!;
  const d = displayFor(app.status, { missingFacts: app.missingFacts, hasMaterial: Boolean(app.material), receipt: app.submission?.receipt ?? null });

  const timeline = [
    { done: true, label: "资料已确认", detail: "教育、项目、技能与联系方式核对完成", ts: app.createdAt },
    { done: Boolean(app.material), label: "简历已准备", detail: app.material ? `岗位版 v${app.material.version} · ${app.material.filename}` : "生成中或未开始", ts: app.material?.generatedAt ?? "" },
    { done: Boolean(app.form), label: "表单已填写", detail: app.form ? `在${app.form.site}填写了 ${app.form.fieldsFilled.length} 项` : "等待填写", ts: app.form?.screenshotAt ?? "" },
    { done: ["submitted", "user_confirmed"].includes(app.status), label: "已提交", detail: app.submission?.receipt ?? (app.status === "submission_unknown" ? "未收到明确回执" : "需要你先检查并确认"), ts: app.submission?.attemptedAt ?? "" },
    { done: ["interview", "offer"].includes(app.status), label: "后续进展", detail: "面试、Offer 等结果来自真实记录或你录入（演示中可自行记录）", ts: "" },
  ];

  const materialVersion = app.material?.version ?? 0;

  return (
    <main className="page" style={{ maxWidth: 780 }}>
      <button className="text-btn" style={{ marginLeft: -8 }} onClick={() => router.push("/applications")}>‹ 返回投递</button>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>{job.company} · {job.title}</h1>
      <p style={{ margin: "8px 0 0", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <StatusPill tone={d.tone}>{d.label}</StatusPill>
        <DemoBadge note="演示回执与演示截图，不来自真实招聘网站" />
      </p>

      {d.blocking.length > 0 && (
        <Notice tone={d.tone === "danger" ? "danger" : "warn"} title={d.label}>
          {d.blocking.join("；")}。
        </Notice>
      )}

      {/* ---------- 检查并提交：最关键的信息最先出现 ---------- */}
      {["reviewing", "submitting", "submitted", "submission_unknown", "user_confirmed"].includes(app.status) && (
        <div className="card" style={{ marginTop: 14 }}>
          <h3 className="h3">{app.status === "reviewing" ? "检查并提交" : "提交信息"}</h3>
          <dl className="fact-grid" style={{ marginTop: 12 }}>
            <div className="fact"><dt>提交给</dt><dd>{app.form?.site ?? `${job.company} 招聘网站`}</dd></div>
            <div className="fact"><dt>附件文件名</dt><dd style={{ wordBreak: "break-all" }}>{app.material?.filename ?? "—"}</dd></div>
            <div className="fact"><dt>材料版本</dt><dd>v{materialVersion}</dd></div>
            <div className="fact"><dt>表单核对</dt><dd>{app.form ? `${app.form.fieldsFilled.length} 项已填` : "—"}</dd></div>
          </dl>
          {app.form && app.form.issues.length > 0 && (
            <Notice tone="warn" title="需要你留意的问题">
              {app.form.issues.join("；")}。
            </Notice>
          )}
          <div className="resume-preview" style={{ maxHeight: 260, overflow: "hidden" }}
            dangerouslySetInnerHTML={{ __html: resumePreviewHtml(demo.state.profile, job.title) }}
            aria-label="已上传简历预览（演示）" />
          <p className="tiny" style={{ marginTop: 8 }}>
            {app.form?.screenshotAt
              ? `申请页面截图获取于 ${app.form.screenshotAt}（演示截图占位：真实产品展示保留页面截图；页面变化后需重新检查）。`
              : "尚无页面截图。"}
          </p>

          {app.status === "reviewing" && (
            <>
              <p className="muted" style={{ marginBottom: 0 }}>
                检查以上内容都正确后，再确认提交。确认只对这一次提交有效，不会自动重试。
              </p>
              <CtaBar>
                <Link className="btn btn-ghost" href={`/jobs/${app.jobId}/prepare`}>返回准备流程</Link>
                <button className="btn btn-primary btn-lg" onClick={() => { setAcknowledged(false); setConfirmOpen(true); }}>
                  检查完毕，准备提交
                </button>
              </CtaBar>
            </>
          )}

          {app.status === "submitting" && (
            <div style={{ marginTop: 12 }}><ActivityLine label="正在提交" /></div>
          )}

          {app.status === "submitted" && (
            <Notice tone="info" title="申请已提交">
              收到招聘网站回执：<b>{app.submission?.receipt}</b>（{app.submission?.attemptedAt}）。
              这是演示回执，真实产品会展示站点真实回执。
            </Notice>
          )}

          {app.status === "submission_unknown" && (
            <Notice tone="warn" title="提交结果还需要确认"
              actions={<button className="btn btn-primary" onClick={() => setVerifyOpen(true)}>我已核实</button>}>
              点击提交后没有收到明确回执。为避免重复投递，自动重试已暂停；你可以到招聘网站核实后在这里记录结果。
              <div className="notice-detail">演示提示：真实产品会提供打开原页面的入口，由你在浏览器中核实。</div>
            </Notice>
          )}

          {app.status === "user_confirmed" && (
            <Notice tone="info" title="已投递 · 由你确认">
              {app.submission?.confirmedByUserAt ?? ""} {app.submission?.note ? `：${app.submission.note}` : ""}
            </Notice>
          )}
        </div>
      )}

      {/* ---------- 缺资料 / 需登录 / 中断 的就地处理 ---------- */}
      {app.status === "missing_facts" && (
        <div className="card" style={{ marginTop: 14 }}>
          <Notice tone="warn" title="这份申请还需要补充资料"
            actions={<Link className="btn btn-primary" href={`/jobs/${app.jobId}/prepare`}>去补充</Link>}>
            {app.missingFacts.join("；")}——岗位明确要求，补充后才能继续。
          </Notice>
        </div>
      )}
      {app.status === "login_required" && (
        <div className="card" style={{ marginTop: 14 }}>
          <Notice tone="warn" title="需要你完成登录"
            actions={<Link className="btn btn-primary" href={`/jobs/${app.jobId}/prepare`}>去完成登录</Link>}>
            扫码、验证码由你本人完成；简历与已填内容已保留。
          </Notice>
        </div>
      )}
      {app.status === "interrupted" && (
        <div className="card" style={{ marginTop: 14 }}>
          <Notice tone="warn" title="准备过程已中断"
            actions={<Link className="btn btn-primary" href={`/jobs/${app.jobId}/prepare`}>检查后继续</Link>}>
            已完成的内容都保留了。
          </Notice>
        </div>
      )}
      {app.status === "site_unavailable" && (
        <div className="card" style={{ marginTop: 14 }}>
          <Notice tone="danger" title="招聘网站暂时无法访问"
            actions={<Link className="btn btn-primary" href={`/jobs/${app.jobId}/prepare`}>稍后继续</Link>}>
            简历与已填内容已保留；这不影响你的资料和其他申请。
          </Notice>
        </div>
      )}

      {/* ---------- 材料 ---------- */}
      {app.material && (
        <div className="card" style={{ marginTop: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
            <h3 className="h3">这份申请的材料</h3>
            <span className="tiny">v{app.material.version} · 依据基础资料 v{app.material.baseVersion} · {app.material.generatedAt}</span>
          </div>
          <p className="tiny">企业将收到的文件名：<b>{app.material.filename}</b></p>
          {app.material.baseVersion < demo.state.baseResumeVersion && (
            <Notice tone="warn" title="资料已更新">
              你在「我的」中更新过基础资料（v{demo.state.baseResumeVersion}）。这份申请使用的是旧版本，建议重新生成后再提交。
              <div className="notice-detail">演示提示：真实产品会在这里提供“重新生成并替换”。</div>
            </Notice>
          )}
          <div className="resume-preview" style={{ maxHeight: 300, overflow: "hidden" }}
            dangerouslySetInnerHTML={{ __html: resumePreviewHtml(demo.state.profile, job.title) }} aria-label="材料预览（演示排版）" />
        </div>
      )}

      {/* ---------- 时间线 ---------- */}
      <div className="card" style={{ marginTop: 14 }}>
        <h3 className="h3">进展</h3>
        <ul className="timeline" style={{ marginTop: 12 }}>
          {timeline.map((item, i) => (
            <li key={i} className={item.done ? "done" : ""}>
              <span className="tl-label">{item.label}</span>
              {item.detail && <div className="tl-detail">{item.detail}</div>}
              {item.ts && <time>{item.ts}</time>}
            </li>
          ))}
        </ul>
        {app.events.length > 0 && (
          <details>
            <summary className="text-btn" style={{ padding: 0 }}>查看完整过程记录</summary>
            <ul className="timeline" style={{ marginTop: 10 }}>
              {[...app.events].reverse().map((e, i) => (
                <li key={i} className="done">
                  <time>{e.ts}</time>
                  <span className="tl-label" style={{ fontSize: 14 }}>{e.label}</span>
                  {e.detail && <div className="tl-detail">{e.detail}</div>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {/* ---------- 提交确认（绑定申请+材料版本，单次使用） ---------- */}
      <Sheet
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="确认提交这份申请"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setConfirmOpen(false)}>再看看</button>
            <button
              className="btn btn-primary"
              disabled={!acknowledged}
              onClick={() => {
                setConfirmOpen(false);
                demo.submitApplication(appId);
              }}
            >
              确认提交
            </button>
          </>
        }
      >
        <p className="muted" style={{ marginTop: 0 }}>
          将向 <b>{app.form?.site}</b> 提交 <b>{job.company} · {job.title}</b> 的申请，附件为 <b>{app.material?.filename}</b>（v{materialVersion}）。
        </p>
        <label className="check-row">
          <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} id="ack-submit" />
          <span className="muted">我已检查公司、岗位、附件与表单内容，确认提交这一次申请。</span>
        </label>
        <p className="tiny">确认只对这一次提交有效；重复点击、刷新或重新进入都不会再次提交。</p>
      </Sheet>

      {/* ---------- 人工核实 ---------- */}
      <Sheet
        open={verifyOpen}
        onClose={() => setVerifyOpen(false)}
        title="记录核实结果"
        footer={
          <button className="btn btn-primary btn-block" disabled={!verifyNote.trim()}
            onClick={() => { demo.markVerifiedByUser(appId, verifyNote.trim()); setVerifyOpen(false); }}>
            标记为已投递 · 由你确认
          </button>
        }
      >
        <div className="field">
          <label htmlFor="verify-note">你在招聘网站上看到了什么？</label>
          <textarea id="verify-note" className="textarea" placeholder="例如：官网申请记录里显示「已投递」"
            value={verifyNote} onChange={(e) => setVerifyNote(e.target.value)} />
          <span className="hint">会记录为「由你确认」，并保存说明与时间。</span>
        </div>
      </Sheet>
    </main>
  );
}
