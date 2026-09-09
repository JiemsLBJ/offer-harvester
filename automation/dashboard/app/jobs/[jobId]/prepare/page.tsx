"use client";

// 准备申请：确认条件 → 准备材料 → 填写申请 → 检查并提交（连续流程）。
// 开始前展示具体岗位与操作范围；进度来自模拟任务的阶段事件（不定进度）。
// 场景分支：缺资料（就地补充）／需登录（用户完成）／网站不可用（保留内容）。

import Link from "next/link";
import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useDemo, type DemoApplication } from "@/app/lib/demo/store";
import { DEMO_JOB_BY_ID, resumePreviewHtml } from "@/app/lib/demo/data";
import { ActivityLine, CtaBar, DemoBadge, Notice, StatusPill } from "@/app/components/ui";

const STEPS = ["确认条件", "准备材料", "填写申请", "检查并提交"] as const;

export default function PreparePage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealPrepare /> : <DemoPreparePage />;
}

import { RealPrepare } from "@/app/components/consumer-flow";
function DemoPreparePage() {
  const params = useParams<{ jobId: string }>();
  const demo = useDemo();
  const jobId = params?.jobId ?? "";
  const job = DEMO_JOB_BY_ID.get(jobId);
  const [missingInput, setMissingInput] = useState("");

  if (!job) {
    return (
      <main className="page" style={{ maxWidth: 680 }}>
        <p className="muted">没有找到这个岗位。<Link className="text-btn" href="/jobs">回到找工作</Link></p>
      </main>
    );
  }

  const app = demo.getApplicationForJob(job.id);
  if (!app) {
    return <StartScreen jobId={jobId} />;
  }
  return <PrepareFlow app={app} missingInput={missingInput} setMissingInput={setMissingInput} />;
}

function StartScreen({ jobId }: { jobId: string }) {
  const demo = useDemo();
  const router = useRouter();
  const job = DEMO_JOB_BY_ID.get(jobId)!;
  const [scope, setScope] = useState(false);
  const manual = !job.fillSupported;

  return (
    <main className="page" style={{ maxWidth: 680 }}>
      <button className="text-btn" style={{ marginLeft: -8 }} onClick={() => router.push(`/jobs/${jobId}`)}>‹ 返回岗位</button>
      <h1 className="page-h1" style={{ marginTop: 10 }}>{manual ? "准备简历" : "准备这份申请"}</h1>
      <p className="page-sub">{job.company} · {job.title}</p>

      <div className="card" style={{ marginTop: 18 }}>
        <b>将要做的事</b>
        {manual ? (
          <ol style={{ margin: "10px 0 0", paddingLeft: 20, display: "grid", gap: 6, fontSize: 14.5 }}>
            <li>核对这份岗位的要求与你确认过的资料（缺什么会就地问你）。</li>
            <li>基于你的资料生成一份<b>岗位版简历</b>，先给你预览。</li>
            <li>申请需要你到{job.company}官网自行完成；我们不上传、不代替你填写。</li>
          </ol>
        ) : (
          <ol style={{ margin: "10px 0 0", paddingLeft: 20, display: "grid", gap: 6, fontSize: 14.5 }}>
            <li>核对这份岗位的要求与你确认过的资料（缺什么会就地问你）。</li>
            <li>基于你的资料生成一份<b>岗位版简历</b>，先给你预览。</li>
            <li>把简历上传到{job.company}的招聘网站并填写申请表（登录、验证由你完成）。</li>
            <li>提交前停下来，等你检查并逐岗位确认。</li>
          </ol>
        )}
        <p className="muted" style={{ marginTop: 12 }}>
          {manual
            ? "不会生成“已填写”或“已提交”状态；简历准备好后引导你去官网。"
            : "提交前会停下来等你检查；没有你的确认不会提交。"}
        </p>
      </div>

      <label className="check-row" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={scope} onChange={(e) => setScope(e.target.checked)} id="scope-ack" />
        <span className="muted">
          {manual
            ? "我了解：只为这 1 个岗位生成简历，不会上传或填写，也不会提交。"
            : "我了解：将为这 1 个岗位准备简历并上传到招聘网站填写申请，提交前会停下来等我检查。"}
        </span>
      </label>

      <CtaBar>
        <button className="btn btn-ghost" onClick={() => router.push(`/jobs/${jobId}`)}>先不准备</button>
        <button className="btn btn-primary btn-lg" disabled={!scope} onClick={() => { demo.startPreparation(jobId); }}>
          {manual ? "开始生成简历" : "开始准备并填写"}
        </button>
      </CtaBar>
    </main>
  );
}

function PrepareFlow({ app, missingInput, setMissingInput }: {
  app: DemoApplication;
  missingInput: string;
  setMissingInput: (v: string) => void;
}) {
  const demo = useDemo();
  const router = useRouter();
  const job = DEMO_JOB_BY_ID.get(app.jobId)!;
  const manual = !job.fillSupported;

  const stepIndex = ((): number => {
    switch (app.status) {
      case "conditions": case "missing_facts": return 0;
      case "materials": case "interrupted": return 1;
      case "filling": case "login_required": case "site_unavailable": return 2;
      default: return 3;
    }
  })();

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <button className="text-btn" style={{ marginLeft: -8 }} onClick={() => router.push(`/jobs/${job.id}`)}>‹ 返回岗位</button>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>{manual ? "准备简历 · " : "准备申请 · "}{job.company} {job.title}</h1>
      <p style={{ margin: 0 }}>
        <DemoBadge note="演示流程：不触达真实招聘网站" />
      </p>

      <ol style={{ display: manual ? "none" : "flex", gap: 8, listStyle: "none", padding: 0, margin: "16px 0 0", flexWrap: "wrap" }} aria-label="准备进度">
        {STEPS.map((label, i) => (
          <li key={label} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <StatusPill tone={i < stepIndex ? "open" : i === stepIndex ? "accent" : "neutral"}>
              {i < stepIndex ? "✓" : ""} {label}
            </StatusPill>
            {i < STEPS.length - 1 && <span className="tiny" aria-hidden>—</span>}
          </li>
        ))}
      </ol>

      {app.status === "conditions" && (
        <div className="card" style={{ marginTop: 16 }}>
          <ActivityLine label="正在整理岗位要求" />
          <p className="muted" style={{ marginBottom: 0 }}>正在把岗位要求与你确认过的资料对照，很快就好。</p>
        </div>
      )}

      {app.status === "missing_facts" && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3 className="h3">还需补充 1 项资料</h3>
          <p className="muted">岗位要求「每周可到岗 4 天以上」。补充后我们会更新资料并继续。</p>
          <div className="field" style={{ maxWidth: 280 }}>
            <label htmlFor="days">每周可到岗天数</label>
            <select id="days" className="select" value={missingInput} onChange={(e) => setMissingInput(e.target.value)}>
              <option value="">请选择…</option>
              <option value="3">3 天</option><option value="4">4 天</option><option value="5">5 天</option>
            </select>
            {!missingInput && <span className="hint">这份申请需要这一项；其他岗位不会自动使用它。</span>}
          </div>
          <button className="btn btn-primary" disabled={!missingInput}
            onClick={() => demo.fillFact(app.jobId, "weeklyDays", missingInput)}>
            补充并继续
          </button>
        </div>
      )}

      {app.status === "materials" && (
        <div className="card" style={{ marginTop: 16 }}>
          <ActivityLine label="正在生成简历" />
          <p className="muted" style={{ marginBottom: 0 }}>基于你确认过的资料生成岗位版简历，生成后先给你预览。</p>
        </div>
      )}

      {app.status === "filling" && (
        <div className="card" style={{ marginTop: 16 }}>
          <ActivityLine label="正在填写申请" />
          <p className="muted" style={{ margin: "8px 0 0" }}>
            正在上传 <b>{app.material?.filename}</b> 到{app.form?.site ?? `${job.company} 招聘网站`}并填写已确认字段。
          </p>
        </div>
      )}

      {app.status === "login_required" && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="warn" title="需要你完成招聘网站登录">
            填写进行到登录步骤时暂停了。扫码、验证码需要由你本人完成；完成后告诉我们继续。
            <div className="notice-detail">简历与已填内容已保留，不会丢失。</div>
          </Notice>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button className="btn btn-primary" onClick={() => demo.completeLogin(app.jobId)}>我已完成登录，继续</button>
            <button className="btn btn-secondary" onClick={() => alert("演示说明：真实产品会打开保留的申请页面窗口，由你完成登录。")}>打开申请页面</button>
          </div>
        </div>
      )}

      {app.status === "site_unavailable" && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="danger" title="招聘网站暂时没有响应">
            填写被网站连接问题打断。<b>简历与已填内容已保留。</b>稍后可以从这里继续，不需要重新准备。
            <div className="notice-detail">技术原因：连接超时（演示场景）。</div>
          </Notice>
          <div style={{ display: "flex", gap: 10 }}>
            <button className="btn btn-primary" onClick={() => demo.continuePreparation(app.jobId)}>稍后再试</button>
            <Link className="btn btn-ghost" href={`/applications/${app.id}`}>先查看申请</Link>
          </div>
        </div>
      )}

      {(app.status === "interrupted") && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="warn" title="准备过程已中断">
            已完成的内容都保留了。
          </Notice>
          {app.material && app.material.baseVersion !== demo.state.baseResumeVersion ? <>
            <p className="muted">资料已更新。需要用最新资料重新生成简历并填写，旧审核不能继续使用。</p>
            <button className="btn btn-primary" onClick={() => demo.regenerate(app.jobId)}>重新生成并准备</button>
          </> : <button className="btn btn-primary" onClick={() => demo.continuePreparation(app.jobId)}>检查后继续</button>}
        </div>
      )}

      {app.material && app.status !== "materials" && (
        <div className="card" style={{ marginTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <h3 className="h3">岗位版简历</h3>
            <span className="tiny">版本 v{app.material.version} · 依据基础资料 v{app.material.baseVersion} · 生成于 {app.material.generatedAt}</span>
          </div>
          <p className="tiny" style={{ margin: "4px 0 12px" }}>企业将收到的文件名：<b>{app.material.filename}</b></p>
          <div className="split split-2">
            <div className="resume-preview" dangerouslySetInnerHTML={{ __html: resumePreviewHtml(demo.state.profile, job.title) }} aria-label="简历预览（演示排版）" />
            <div>
              <b style={{ fontSize: 14 }}>这次的调整</b>
              <ul className="delta-list" style={{ marginTop: 8 }}>
                {app.material.adjustments.map((a, i) => (
                  <li key={i}>
                    <span className={`delta-tag delta-tag-${a.kind}`}>
                      {{ reorder: "顺序", polish: "表达", fact: "事实" }[a.kind]}
                    </span>
                    <span>{a.text}</span>
                  </li>
                ))}
              </ul>
              <p className="tiny" style={{ marginTop: 10 }}>
                标注「事实」的改动请重点核对：数字、时间、机构名都来自你确认过的资料，不会新增。
              </p>
              <button className="btn btn-secondary" onClick={() => alert("演示说明：真实产品会打开基础简历对照视图，可调整生成说明后重新生成。")}>
                调整生成说明
              </button>
            </div>
          </div>
        </div>
      )}

      {app.status === "reviewing" && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="info" title="填写完成，等你检查">
            已保留填写后的申请页面。检查无误后，去申请详情里完成提交确认。
          </Notice>
          <Link className="btn btn-primary" href={`/applications/${app.id}`}>检查这份申请</Link>
        </div>
      )}

      {app.status === "submission_unknown" && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="warn" title="提交结果还需要确认">
            点击提交后没有收到明确回执。为避免重复投递，自动重试已暂停。
          </Notice>
          <Link className="btn btn-primary" href={`/applications/${app.id}`}>去核实</Link>
        </div>
      )}

      {app.status === "manual_only" && (
        <div className="card" style={{ marginTop: 16 }}>
          <Notice tone="info" title="简历已就绪，请在官网完成申请"
            actions={<Link className="btn btn-primary" href={`/applications/${app.id}`}>查看简历与记录</Link>}>
            {job.company}不支持辅助填写。对照上面的简历，到公司官网自行完成申请；完成后可以在申请记录里把结果标记为「由你确认」。
          </Notice>
        </div>
      )}

      <CtaBar>
        <Link className="btn btn-ghost" href={`/applications/${app.id}`}>查看申请记录</Link>
      </CtaBar>
    </main>
  );
}
