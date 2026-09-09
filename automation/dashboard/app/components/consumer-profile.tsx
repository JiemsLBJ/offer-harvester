"use client";

import Link from "next/link";
import { useState } from "react";
import { consumer, readable, useConsumer, type Facts, type Profile } from "@/app/lib/consumer";
import { Card, Notice, Section } from "./ui";

function Field({ label, value, onChange, multiline = false, type = "text" }: { label: string; value: unknown; onChange: (v: string) => void; multiline?: boolean; type?: string }) {
  return <label className="consumer-field"><span>{label}</span>{multiline
    ? <textarea className="input" rows={4} value={readable(value)} onChange={e => onChange(e.target.value)} />
    : <input className="input" type={type} value={readable(value)} onChange={e => onChange(e.target.value)} />}</label>;
}

export function RealProfile() {
  const { data, error, reload } = useConsumer<Profile>("profile");
  return <main className="page consumer-page"><Link className="text-btn" href="/me">‹ 我的</Link><h1 className="page-h1">完善求职资料</h1>
    <p className="page-sub">导入简历后逐项核对，或直接填写。你确认的内容将用于简历和申请。</p>
    {error && <Notice tone="danger" title={error} actions={<button className="btn btn-secondary" onClick={reload}>重新连接</button>} />}
    {data ? <ProfileEditor key={data.version} initial={data} /> : !error && <p role="status">正在读取本机资料…</p>}
  </main>;
}

function ProfileEditor({ initial }: { initial: Profile }) {
  const [facts, setFacts] = useState<Facts>(initial.profile);
  const [prefs, setPrefs] = useState(initial.preferences);
  const [version, setVersion] = useState(initial.version);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<{ text: string; warnings: string[]; filename: string } | null>(null);
  const update = (next: Facts) => { setFacts(next); setAck(false); setMessage(""); };
  const group = (key: "identity" | "skills" | "availability" | "self_intro", field: string, value: unknown) => update({ ...facts, [key]: { ...facts[key], [field]: value } });
  async function upload(file: File | undefined) {
    if (!file) return;
    setError(""); setMessage("");
    if (!/\.(pdf|docx)$/i.test(file.name) || file.size > 8 * 1024 * 1024) { setError("请选择 8 MB 以内的 PDF 或 DOCX 简历"); return; }
    setBusy(true);
    try {
      const content = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1]); r.onerror = () => reject(new Error("文件读取失败")); r.readAsDataURL(file); });
      const result = await consumer.post<{ draft: Facts; text: string; warnings: string[]; filename: string }>("imports", { filename: file.name, content_base64: content });
      update(result.draft); setDraft(result); setMessage("已读取为待确认草稿，请对照原件检查以下每个分组，再确认保存。");
    } catch (e) { setError(e instanceof Error ? e.message : "导入失败"); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError(""); setMessage("");
    try {
      const saved = await consumer.post<Profile>("profile", { profile: facts, preferences: prefs, expected_version: version, confirmed: ack });
      setFacts(saved.profile); setVersion(saved.version); setAck(false); setMessage("资料已保存，之后生成的简历会使用这份资料。");
    } catch (e) { setError(e instanceof Error ? e.message : "保存失败"); }
    finally { setBusy(false); }
  }
  const lists = [
    { key: "education" as const, title: "教育经历", fields: [["school", "学校"], ["major", "专业"], ["level", "学历"], ["start", "开始年月"], ["end", "结束年月 / 预计毕业"]] },
    { key: "experience" as const, title: "实习与工作经历", fields: [["company", "公司 / 机构"], ["role", "岗位"], ["start", "开始年月"], ["end", "结束年月"]] },
    { key: "projects" as const, title: "项目经历", fields: [["name", "项目名称"], ["role", "担任角色"], ["start", "开始年月"], ["end", "结束年月"]] },
  ];
  return <div className="consumer-stack">
    <Card><h2 className="section-h2">先导入已有简历</h2><p className="muted">支持可提取文字的 PDF、DOCX，最大 8 MB。扫描件请改用文字版。请先移除证件号码。</p>
      <label className="consumer-field"><span>选择简历文件</span><input type="file" accept=".pdf,.docx" disabled={busy} onChange={e => { void upload(e.target.files?.[0]); e.target.value = ""; }} /></label>
      {draft && <details><summary>对照导入原文 · {draft.filename}</summary><ul>{draft.warnings.map((w,i) => <li key={i}>{w}</li>)}</ul><pre className="consumer-text">{draft.text}</pre></details>}
    </Card>
    <fieldset disabled={busy} className="consumer-stack consumer-fieldset">
    <Section title="联系方式"><Card><div className="consumer-grid">{[["name", "姓名"], ["phone", "联系电话"], ["email", "邮箱"], ["location", "所在城市"]].map(([k,l]) => <Field key={k} label={l} value={facts.identity[k]} onChange={v => group("identity",k,v)} />)}</div></Card></Section>
    {lists.map(({ key, title, fields }) => <Section key={key} title={title} action={<button className="text-btn" onClick={() => update({ ...facts, [key]: [...facts[key], {}] })}>添加{title}</button>}>
      <div className="consumer-stack">{facts[key].length === 0 && <p className="muted">没有可填写的经历可以留空。</p>}{facts[key].map((row, i) => {
        const change = (field: string, value: unknown) => update({ ...facts, [key]: facts[key].map((r,n) => n === i ? { ...r, [field]: value } : r) });
        return <Card key={i}><div className="consumer-row"><b>{title} {i + 1}</b><button className="text-btn" aria-label={`移除${title}${i+1}`} onClick={() => update({ ...facts, [key]: facts[key].filter((_,n) => n !== i) })}>移除</button></div>
          <div className="consumer-grid">{fields.map(([k,l]) => <Field key={k} label={l} value={row[k]} onChange={v => change(k,v)} />)}</div>
          <Field label="真实经历与成果（每行一条）" multiline value={Array.isArray(row.bullets) ? row.bullets.join("\n") : Array.isArray(row.highlights) ? row.highlights.join("\n") : row.description}
            onChange={v => { const next = { ...row, bullets: v.split("\n"), highlights: [], description: "" }; update({ ...facts, [key]: facts[key].map((r,n) => n === i ? next : r) }); }} />
        </Card>;
      })}</div>
    </Section>)}
    <Section title="技能与介绍"><Card><div className="consumer-grid">{[["programming", "编程技能"], ["software", "软件工具"], ["domain", "专业技能"], ["languages", "语言能力"]].map(([k,l]) => <Field key={k} label={`${l}（用顿号分隔）`} value={facts.skills[k]} onChange={v => group("skills",k,v.split(/[、，,]/).filter(Boolean))} />)}</div>
      <Field label="获奖与荣誉（每行一条）" multiline value={facts.awards.map(readable).join("\n")} onChange={v => update({ ...facts, awards: v.split("\n").filter(Boolean) })} />
      <Field label="个人介绍" multiline value={facts.self_intro.zh_200} onChange={v => group("self_intro","zh_200",v)} />
    </Card></Section>
    <Section title="到岗安排"><Card><div className="consumer-grid">{[["start_date", "最早到岗日期（如 2026-10-01 或立即）"], ["days_per_week", "每周可到岗天数（1–7）"], ["min_months", "可实习月数（1–36）"]].map(([k,l]) => <Field key={k} label={l} value={facts.availability[k]} onChange={v => group("availability",k,v)} />)}</div></Card></Section>
    <Section title="求职偏好"><Card><div className="consumer-grid">{[["stage", "求职阶段"], ["field", "目标方向"], ["city", "目标城市"]].map(([k,l]) => <Field key={k} label={l} value={prefs[k]} onChange={v => { setPrefs({ ...prefs, [k]: v }); setAck(false); setMessage(""); }} />)}</div></Card></Section>
    <label className="consumer-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>我已核对以上资料，内容真实准确，同意用于之后由我启动的简历和申请。</span></label>
    </fieldset>
    {error && <Notice tone="danger" title={error} />}{message && <Notice tone="info" title={message} />}
    <div className="consumer-actions"><button className="btn btn-primary" disabled={busy || !ack} onClick={() => void save()}>{busy ? "正在处理…" : "确认并保存资料"}</button><Link className="btn btn-secondary" href="/jobs">去找工作</Link></div>
  </div>;
}
