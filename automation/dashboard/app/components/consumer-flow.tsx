"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { API_BASE, api } from "@/app/lib/api";
import { ACTIVE_STAGES, DONE_STAGES, consumer, useConsumer, type Assessment, type ConsumerApplication, type Material, type PrepareContext } from "@/app/lib/consumer";
import { Card, Notice, Section, Sheet, StatusPill } from "./ui";

export function AssessmentView({ assessment }: { assessment: Assessment | null }) {
  if (!assessment) return null;
  return <Section title="先核对岗位条件" subtitle={assessment.summary}><Card>
    {assessment.rows.map((r,i) => <div className="consumer-condition" key={i}><div><b>{r.requirement}</b>{r.evidence.length > 100 ? <details><summary>查看资料中的依据</summary><p className="muted">{r.evidence}</p></details> : <p className="muted">{r.evidence || r.note}</p>}</div><StatusPill tone={r.verdict === "matched" ? "open" : "warn"}>{r.verdict === "matched" ? "有事实依据" : r.verdict === "mismatch" ? "条件不一致" : "需要核对"}</StatusPill></div>)}
    <details><summary>岗位中的其他内容也请逐项核对</summary><ul>{assessment.other_requirements.map((r,i) => <li key={i}>{r}</li>)}</ul></details>
  </Card></Section>;
}

export function MaterialView({ material, stale = false }: { material: Material; stale?: boolean }) {
  return <Section title="这次申请的简历"><Card><div className="consumer-row"><b className="consumer-filename">{material.filename}</b><StatusPill tone={stale ? "warn" : "neutral"}>{stale ? "资料已更新" : "已生成 PDF"}</StatusPill></div>
    <p className="muted">{material.created_at} · {material.validation.pages} 页 · {material.validation.photo_used ? "含已配置照片" : "无照片"}</p>
    <a className="btn btn-secondary" href={consumer.file(material.id)} target="_blank" rel="noreferrer">打开 / 下载 PDF</a>
    <details className="consumer-preview"><summary>查看完整简历预览</summary>
      {/* Real local PDF render; dimensions vary with the paper, not a remote optimization service. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={consumer.file(material.id, true)} alt={`简历完整页面：${material.filename}`} />
    </details>
    <details><summary>查看本次调整与省略内容</summary><ul>{material.adjustments.map((x,i) => <li key={i}>{x}</li>)}</ul>{material.validation.omitted.length ? <><p>为保持一页，本次省略：</p><ul>{material.validation.omitted.map((x,i) => <li key={i}>{x}</li>)}</ul></> : <p>没有省略经历条目。</p>}</details>
  </Card></Section>;
}

export function RealPrepare() {
  const { jobId } = useParams<{ jobId: string }>();
  const router = useRouter();
  const { data, error, reload } = useConsumer<PrepareContext>(`jobs/${jobId}`);
  const [scope, setScope] = useState("materials");
  const [ack, setAck] = useState(false);
  const [filename, setFilename] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [regenerate, setRegenerate] = useState(false);
  async function start() {
    if (!data) return;
    setBusy(true); setFailure("");
    try {
      const result = await consumer.post<{ application_id: string }>(`jobs/${jobId}/prepare`, { scope, acknowledged: ack, filename, regenerate, profile_version: data.profile.version, job_version: data.job_version });
      router.push(`/applications/${result.application_id}`);
    } catch (e) { setFailure(e instanceof Error ? e.message : "暂时无法准备申请"); }
    finally { setBusy(false); }
  }
  return <main className="page consumer-page"><Link className="text-btn" href={`/jobs/${jobId}`}>‹ 岗位详情</Link><h1 className="page-h1">准备这份申请</h1>
    {error && <Notice tone="danger" title={error} actions={<button className="btn btn-secondary" onClick={reload}>重试</button>} />}
    {!data && !error && <p role="status">正在读取岗位与资料…</p>}
    {data && <div className="consumer-stack"><p className="page-sub">{data.job.company} · {data.job.title}</p>
      {data.application && <Notice tone="info" title={`已有申请：${data.application.label}`} actions={<Link className="btn btn-secondary" href={`/applications/${data.application.id}`}>查看这份申请</Link>} />}
      {data.problem && <Notice tone="warn" title={data.problem} />}
      {!!data.profile.missing.length && <Notice tone="warn" title={`先补充：${data.profile.missing.join("、")}`} actions={<Link className="btn btn-primary" href="/me/preferences">完善资料</Link>} />}
      <AssessmentView assessment={data.assessment} />
      <Card><h2 className="section-h2">这次帮你做到哪一步</h2>
        <label className="consumer-check"><input type="radio" name="scope" checked={scope === "materials"} onChange={() => { setScope("materials"); setAck(false); }} /><span><b>先准备简历</b><br /><span className="muted">生成可查看、可下载的岗位简历。</span></span></label>
        {data.capability.fill_supported && <label className="consumer-check"><input type="radio" name="scope" checked={scope === "prepare_and_fill"} onChange={() => { setScope("prepare_and_fill"); setAck(false); }} /><span><b>准备简历并填写申请</b><br /><span className="muted">会打开本机 Chrome，上传本次简历并填写确认资料。登录与验证码由你完成，提交前停下来供你检查。</span></span></label>}
        {!data.capability.fill_supported && <p className="muted">{data.capability.label}</p>}
        <details><summary>文件名与重新生成</summary><label className="consumer-field"><span>对方收到的文件名（可留空自动命名，以 .pdf 结尾）</span><input className="input" value={filename} onChange={e => { setFilename(e.target.value); setAck(false); }} /></label>
          <label className="consumer-check"><input type="checkbox" checked={regenerate} onChange={e => { setRegenerate(e.target.checked); setAck(false); }} />重新生成一份简历</label>
        </details>
      </Card>
      <label className="consumer-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>我已核对这份岗位的条件和个人资料，同意本次选择的操作范围；条件不一致处按实际情况填写。</span></label>
      {failure && <Notice tone="danger" title={failure} />}
      <button className="btn btn-primary" disabled={busy || !ack || !!data.problem || !!data.profile.missing.length || !!data.application?.attempt || (data.application ? DONE_STAGES.has(data.application.stage) || ACTIVE_STAGES.has(data.application.stage) || data.application.stage === "submission_unknown" : false)} onClick={() => void start()}>{busy ? "正在保存准备请求…" : scope === "materials" ? "开始生成简历" : "开始准备并填写"}</button>
    </div>}
  </main>;
}

export function RealApplication() {
  const { applicationId } = useParams<{ applicationId: string }>();
  const { data: app, error, reload } = useConsumer<ConsumerApplication>(`applications/${applicationId}`, true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [ack, setAck] = useState(false);
  const [note, setNote] = useState("");
  const [verify, setVerify] = useState(false);
  async function act(action: "review" | "submit" | "verify" | "focus") {
    setBusy(true); setFailure("");
    try {
      if (action === "focus") { const result = await api.browserFocus(applicationId); if (!result.ok) throw new Error("原页面暂时无法唤起，请手动打开保留的 Chrome 窗口"); }
      else await consumer.post(`applications/${applicationId}/${action}`, { review_id: confirm, acknowledged: ack, note });
      if (action === "submit") setConfirm(null);
      if (action === "verify") { setVerify(false); setNote(""); }
      reload();
    } catch (e) { setFailure(e instanceof Error ? e.message : "操作未完成"); }
    finally { setBusy(false); }
  }
  const locked = !!app?.attempt || !!app && (DONE_STAGES.has(app.stage) || app.stage === "submission_unknown");
  const canReview = !!app && !locked && !app.stale && ["reviewing", "review_ready"].includes(app.stage);
  const reviewValid = app?.review?.valid && !app.review.issues.length && !error;
  return <main className="page consumer-page"><Link className="text-btn" href="/applications">‹ 我的投递</Link>
    {error && <Notice tone="danger" title={error} />}
    {!app && !error && <p role="status">正在读取申请…</p>}
    {app && <div className="consumer-stack"><div><p className="page-sub">{app.company}</p><h1 className="page-h1">{app.title}</h1></div>
      <Card><StatusPill tone={locked ? "neutral" : "accent"}>{app.label}</StatusPill><p role="status">{app.preparation.message || app.next_action || "查看本机保存的申请记录。"}</p>
        {app.stage === "submission_unknown" && <Notice tone="warn" title="还没有确认提交结果" detail="请先去官网查看申请记录。系统已阻止重复提交；核实后可在这里记录结果。" />}
        {!!app.preparation.issues?.length && <ul>{app.preparation.issues.map((issue,i) => <li key={i}>{issue}</li>)}</ul>}
        <div className="consumer-actions">
          {canReview && <button className="btn btn-primary" disabled={busy} onClick={() => void act("review")}>检查当前表单</button>}
          {!locked && app.preparation.scope === "prepare_and_fill" && <button className="btn btn-secondary" disabled={busy} onClick={() => void act("focus")}>打开原申请页面</button>}
          {!locked && !ACTIVE_STAGES.has(app.stage) && app.job && <Link className={`btn ${app.stale ? "btn-primary" : "btn-secondary"}`} href={`/jobs/${app.job.job_id}/prepare`}>{app.stale ? "更新资料后重新生成" : "继续准备"}</Link>}
          {app.url && <a className="text-btn" href={app.url} target="_blank" rel="noreferrer">去官网核对</a>}
        </div>
      </Card>
      {failure && <Notice tone="danger" title={failure} />}
      {app.material && <MaterialView material={app.material} stale={app.stale} />}
      {app.review && !locked && <Section title="当前表单检查结果"><Card>
        <p>{app.review.issues.length ? "请先在原申请页面处理问题，然后重新检查。" : "请对照完整截图和简历，检查岗位、联系方式与每项回答。"}</p>
        <p className="muted">已填写：{app.review.fields.join("、") || "请在截图和原页面逐项检查"}</p>
        {!!app.review.issues.length && <ul>{app.review.issues.map((x,i) => <li key={i}>{x}</li>)}</ul>}
        <details className="consumer-preview"><summary>查看当前申请页面截图</summary>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`${API_BASE}${app.review.screenshot_url}`} alt="本次检查时的招聘网站申请页面，敏感字段已遮盖" />
        </details>
        <button className="btn btn-primary" disabled={busy || !reviewValid || !!error} onClick={() => { setAck(false); setConfirm(app.review!.id); }}>检查并提交</button>
        {!reviewValid && <p className="muted">本次检查不可用于提交，请处理问题后重新检查当前表单。</p>}
      </Card></Section>}
      {(app.receipt || app.attempt?.note) && <Section title="结果记录"><Card><p className="consumer-text">{app.attempt?.note || app.receipt}</p><p className="muted">{app.attempt?.outcome === "user_confirmed" ? "来源：你的人工核实，尚非系统采集的官网回执。" : "按本机保存的回执或历史记录展示。"}</p></Card></Section>}
      {(app.stage === "submission_unknown" || ["manual_only", "materials_ready"].includes(app.stage)) && <button className="btn btn-secondary" disabled={busy} onClick={() => { setAck(false); setVerify(true); }}>我已在官网核实投递结果</button>}
      <AssessmentView assessment={app.assessment} />
      {!!app.preparation.events?.length && <Section title="准备记录"><Card><ol className="consumer-timeline">{app.preparation.events.map((e,i) => <li key={i}><b>{e.message}</b><time className="muted">{e.at}</time></li>)}</ol></Card></Section>}
    </div>}
    <Sheet open={!!confirm} onClose={() => { if (!busy) setConfirm(null); }} title="确认提交这份申请" footer={<button className="btn btn-primary" disabled={busy || !ack || !reviewValid || app?.review?.id !== confirm} onClick={() => void act("submit")}>{busy ? "正在确认…" : "确认提交一次"}</button>}>
      <p>{app?.company} · {app?.title}</p><p className="consumer-filename">简历：{app?.material?.filename}</p><p className="muted">确认仅对当前表单和这份简历有效。页面或资料变化后需要重新检查；系统不会自动重试提交。</p>
      <label className="consumer-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>我已逐项检查简历和当前申请页面，确认现在向这家公司提交这份申请。</span></label>
      {failure && <Notice tone="danger" title={failure} />}
    </Sheet>
    <Sheet open={verify} onClose={() => { if (!busy) setVerify(false); }} title="记录官网核实结果" footer={<button className="btn btn-primary" disabled={busy || !ack || !note.trim()} onClick={() => void act("verify")}>保存人工核实记录</button>}>
      <p>只有看到官网已投递记录后，才保存为“已人工核实”。若仍未确认，请关闭此窗口保留待核实状态。</p>
      <label className="consumer-field"><span>官网显示的结果与核实时间</span><textarea className="input" rows={4} value={note} maxLength={1000} onChange={e => setNote(e.target.value)} /></label>
      <label className="consumer-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>我已在官网确认这份申请投递成功。</span></label>{failure && <Notice tone="danger" title={failure} />}
    </Sheet>
  </main>;
}
