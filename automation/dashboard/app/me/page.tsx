"use client";

// 我的：系统设置式分组列表。每行 = 标题 + 当前摘要 + 进入箭头。
// 缺失用「还需补充 N 项」表达具体缺口，不做没有依据的完整度分数。

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_RESUME_BASE } from "@/app/lib/demo/data";
import { CtaBar, DemoBadge } from "@/app/components/ui";

export default function MePage() {
  const { mode } = useDemo();
  return mode === "real" ? <RealMe /> : <DemoMePage />;
}

import { RealMe } from "@/app/components/consumer-home";
function DemoMePage() {
  const demo = useDemo();
  const router = useRouter();
  const profile = demo.state.profile;
  const missingCount = profile.missing.length;

  const groups: Array<{ title: string; rows: Array<{ href?: string; label: string; summary: string; onClick?: () => void; extra?: React.ReactNode }> }> = [
    {
      title: "求职材料",
      rows: [
        { href: "/me/resumes", label: "我的简历", summary: `基础简历 1 份 · ${DEMO_RESUME_BASE.filename}` },
        { href: "/me/preferences", label: "个人资料", summary: missingCount > 0 ? `还需补充 ${missingCount} 项` : "资料完整" },
        { href: "/me/preferences", label: "求职偏好", summary: `${demo.state.prefs.stage} · ${demo.state.prefs.field} · ${demo.state.prefs.city}` },
      ],
    },
    {
      title: "通用",
      rows: [
        { href: "/jobs?fav=1", label: "收藏岗位", summary: `${demo.state.favorites.length} 个收藏（收藏不代表准备或投递）` },
        { href: "/me/devices", label: "连接设备", summary: "把手机连接到这台电脑（即将推出）" },
        { href: "/me/preferences#notify", label: "通知", summary: "截止提醒与需要你处理的事项" },
        { href: "/me/service-status", label: "服务状态", summary: "岗位来源的更新情况" },
      ],
    },
  ];

  return (
    <main className="page" style={{ maxWidth: 720 }}>
      <h1 className="page-h1">我的</h1>
      <p className="page-sub">
        {demo.mode === "demo" ? <>演示模式。<DemoBadge note="演示数据仅保存在本浏览器" /></> : "本机模式。"}
      </p>

      {demo.mode === "real" && <div className="card" style={{ marginTop: 16 }}><b>本机真实记录</b><p className="muted">真实资料与简历编辑尚未接入此界面。申请记录可在本机看板管理。</p><Link className="btn btn-primary" href="/dashboard">打开本机看板</Link></div>}
      {groups.filter((group) => demo.mode === "demo" || group.title !== "求职材料").map((group) => (
        <section className="section" key={group.title} aria-label={group.title}>
          <h2 className="section-h2" style={{ fontSize: 15, color: "var(--text-2)", marginBottom: 8 }}>{group.title}</h2>
          <div className="card" style={{ padding: 0 }}>
            <div className="row-list">
              {group.rows.filter((row) => demo.mode === "demo" || (row.label !== "收藏岗位" && row.label !== "通知")).map((row) => (
                <Link className="row" key={row.label} href={row.href ?? "#"}
                  onClick={(e) => { if (!row.href) { e.preventDefault(); row.onClick?.(); } }}>
                  <span className="row-main">
                    <span className="row-title" style={{ fontSize: 15 }}>{row.label}</span>
                    <span className="row-sub">{row.summary}</span>
                  </span>
                  <span aria-hidden style={{ color: "var(--text-3)" }}>›</span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      ))}

      <section className="section" aria-label="数据管理">
        <h2 className="section-h2" style={{ fontSize: 15, color: "var(--text-2)", marginBottom: 8 }}>数据管理</h2>
        <div className="card" style={{ padding: 0 }}>
          <div className="row-list">
            <button className="row" onClick={() => alert("演示说明：真实产品的导出范围是「你的确认资料 + 生成的简历版本 + 申请记录」，以本机文件形式导出。")}>
              <span className="row-main"><span className="row-title" style={{ fontSize: 15 }}>导出我的数据</span>
                <span className="row-sub">导出确认资料、简历版本与申请记录（本机文件）</span></span>
              <span aria-hidden>›</span>
            </button>
            <button className="row" onClick={async () => { if (window.confirm("重置演示数据？这将清除本浏览器中的演示申请、收藏与引导记录（不影响真实数据）。")) { if (!(await demo.resetDemo())) { demo.setMode("demo"); router.push("/onboarding"); } } }}>
              <span className="row-main"><span className="row-title" style={{ fontSize: 15 }}>重置演示数据</span>
                <span className="row-sub">清除本浏览器中的演示申请、收藏与引导记录</span></span>
              <span aria-hidden>›</span>
            </button>
            <div className="row" style={{ cursor: "default" }}>
              <span className="row-main"><span className="row-title" style={{ fontSize: 15 }}>删除全部数据</span>
                <span className="row-sub">真实产品的删除范围与保留边界将在实现时明确说明</span></span>
            </div>
          </div>
        </div>
      </section>

      <CtaBar>
        <button className="btn btn-secondary" onClick={() => demo.setMode(demo.mode === "demo" ? "real" : "demo")}>
          {demo.mode === "demo" ? "切换到真实模式（本机数据）" : "切换回演示模式"}
        </button>
      </CtaBar>
    </main>
  );
}
