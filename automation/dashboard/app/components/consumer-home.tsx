"use client";

import Link from "next/link";
import { useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { DONE_STAGES, useConsumer, type ConsumerApplication, type Material, type Profile } from "@/app/lib/consumer";
import { Card, EmptyState, Notice, Section, StatusPill } from "./ui";
import { MaterialView } from "./consumer-flow";

function ApplicationCard({ app }: { app: ConsumerApplication }) {
  return <Card><div className="consumer-row"><Link className="job-title-link" href={`/applications/${app.id}`}>{app.title}</Link><StatusPill tone="neutral">{app.label}</StatusPill></div><p className="muted">{app.company}</p><p>{app.preparation.message || app.next_action || "查看申请记录与下一步"}</p></Card>;
}
export function RealApplications() {
  const { data, error, reload } = useConsumer<{ items: ConsumerApplication[] }>("applications", true);
  const [tab, setTab] = useState("全部");
  const rows = (data?.items || []).filter(a => tab === "全部" || (tab === "已投递" ? DONE_STAGES.has(a.stage) : !DONE_STAGES.has(a.stage)));
  return <main className="page"><h1 className="page-h1">我的投递</h1><p className="page-sub">每份申请的材料、当前进度与下一步，都保存在本机。</p>
    <div className="consumer-actions">{["全部", "准备与待处理", "已投递"].map(t => <button key={t} className={`btn ${tab === t ? "btn-primary" : "btn-secondary"}`} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}<Link className="text-btn" href="/dashboard">管理后续进展</Link></div>
    {error && <Notice tone="danger" title={error} actions={<button className="btn btn-secondary" onClick={reload}>重试</button>} />}
    <div className="consumer-stack">{rows.map(app => <ApplicationCard key={app.id} app={app} />)}</div>
    {data && !rows.length && <EmptyState title="还没有这类申请" actions={<Link className="btn btn-primary" href="/jobs">去找工作</Link>}>选一个岗位，开始准备你的第一份申请。</EmptyState>}
    {!data && !error && <p role="status">正在读取申请…</p>}
  </main>;
}
export function RealToday() {
  const { data: profile, error: profileError } = useConsumer<Profile>("profile");
  const { data, error } = useConsumer<{ items: ConsumerApplication[] }>("applications", true);
  const pending = (data?.items || []).filter(a => !DONE_STAGES.has(a.stage));
  return <main className="page"><h1 className="page-h1">今天</h1><p className="page-sub">从一个合适的岗位开始，一步步准备好申请。</p><div className="consumer-stack">
    {(error || profileError) && <Notice tone="danger" title={error || profileError} />}
    {profile && <Card><h2 className="section-h2">{profile.missing.length ? "先让简历里的事实准备好" : `${profile.profile.identity.name}，资料已就绪`}</h2><p className="muted">{profile.missing.length ? `待补充：${profile.missing.join("、")}` : "找一个感兴趣的岗位，核对条件后即可生成岗位简历。"}</p><Link className="btn btn-primary" href={profile.missing.length ? "/me/preferences" : "/jobs"}>{profile.missing.length ? "完善求职资料" : "找工作"}</Link></Card>}
    <Section title={`继续处理 · ${pending.length}`} action={<Link className="text-btn" href="/applications">全部申请</Link>}><div className="consumer-stack">{pending.slice(0,5).map(app => <ApplicationCard key={app.id} app={app} />)}{data && !pending.length && <Card><p>目前没有待处理申请。去收藏几个岗位，随时回来准备。</p></Card>}</div></Section>
  </div></main>;
}
export function RealMe() {
  const demo = useDemo();
  const { data: profile, error } = useConsumer<Profile>("profile");
  const { data: system } = useConsumer<{ checks: { name: string; ok: boolean }[]; ready: boolean }>("system");
  return <main className="page consumer-page"><h1 className="page-h1">我的</h1><p className="page-sub">本机真实模式 · 资料和申请保存在这台电脑上。</p><div className="consumer-stack">
    {error && <Notice tone="danger" title={error} />}
    <Card><h2 className="section-h2">{profile?.profile.identity.name || "建立你的求职资料"}</h2><p className="muted">{profile?.missing.length ? `待完善：${profile.missing.join("、")}` : "确认资料后，简历和申请会使用同一份事实。"}</p><Link className="btn btn-primary" href="/me/preferences">编辑资料与求职偏好</Link></Card>
    <Card><div className="consumer-stack">{[["/me/resumes", "我的简历"], ["/jobs?fav=1", "收藏岗位"], ["/applications", "我的投递"], ["/dashboard", "后续进展与资料缺口"]].map(([href,title]) => <Link className="consumer-menu" key={href} href={href}><b>{title}</b><span aria-hidden>›</span></Link>)}</div></Card>
    {system && <Section title="本机自检"><Card>{system.checks.map(c => <div className="consumer-condition" key={c.name}><span>{c.name}</span><StatusPill tone={c.ok ? "open" : "warn"}>{c.ok ? "可用" : "需要安装"}</StatusPill></div>)}{!system.ready && <p className="muted">请重新运行“一键启动”，根据自检提示补齐组件。</p>}</Card></Section>}
    <button className="btn btn-secondary" onClick={() => demo.setMode("demo")}>试用演示模式</button>
  </div></main>;
}
export function RealMaterials() {
  const { data, error } = useConsumer<{ items: Material[] }>("materials");
  return <main className="page consumer-page"><Link className="text-btn" href="/me">‹ 我的</Link><h1 className="page-h1">我的简历</h1><p className="page-sub">每份简历保留生成时的版本，修改资料后需要为申请重新生成。</p>{error && <Notice tone="danger" title={error} />}<div className="consumer-stack">{data?.items.map(m => <MaterialView key={m.id} material={m} />)}</div>{data && !data.items.length && <EmptyState title="还没有生成岗位简历" actions={<Link className="btn btn-primary" href="/jobs">找一个岗位开始</Link>}>先核对岗位条件，再生成针对这份工作的简历。</EmptyState>}</main>;
}
