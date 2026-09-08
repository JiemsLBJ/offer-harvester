"use client";

// 四入口外壳：桌面侧栏 / 手机底栏，顺序一致（今天·找工作·投递·我的）。
// 导航只负责切换内容；操作按钮放在对应任务中。

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Briefcase20Regular,
  Home20Regular,
  Person20Regular,
  Send20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from "@fluentui/react-icons";
import { useTheme } from "@/app/lib/theme";
import { useDemo } from "@/app/lib/demo/store";
import { DemoBadge, Notice } from "./ui";

const TABS = [
  { href: "/today", label: "今天", icon: Home20Regular },
  { href: "/jobs", label: "找工作", icon: Briefcase20Regular },
  { href: "/applications", label: "投递", icon: Send20Regular },
  { href: "/me", label: "我的", icon: Person20Regular },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggle } = useTheme();
  const demo = useDemo();
  if (!demo.ready) return <main className="page" role="status">正在读取本机设置…</main>;
  const legacy = pathname.startsWith("/dashboard");
  const real = legacy || demo.mode === "real";
  const demoOnly = demo.mode === "real" && (pathname === "/me/preferences" || pathname === "/me/resumes" || pathname === "/onboarding" || pathname.endsWith("/prepare") || pathname.startsWith("/applications/"));
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  const needsAttention = !real
    ? demo.listApplications().filter((a) => ["reviewing", "submission_unknown", "login_required", "missing_facts"].includes(a.status)).length
    : 0;

  return (
    <div className={`app-frame${legacy ? " legacy-dashboard" : ""}`}>
      <nav className="side-nav" aria-label="主导航">
        <Link href="/today" className="side-brand">
          <span className="brand-mark" aria-hidden>职</span>
          Offer Harvester
        </Link>
        {TABS.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={legacy ? `${href}?mode=real` : href} className={`nav-item ${isActive(href) ? "active" : ""}`}>
            <Icon aria-hidden />
            {label}
            {href === "/applications" && needsAttention > 0 && (
              <span className="pill pill-warn badge-n num" aria-label={`${needsAttention} 个申请需要处理`}>{needsAttention}</span>
            )}
          </Link>
        ))}
        <div className="side-foot">
          {!real && (
            <span className="demo-pill" style={{ alignSelf: "flex-start" }} title="演示数据仅保存在本浏览器，不会触达真实招聘网站">演示模式</span>
          )}
          <button className="nav-item" onClick={toggle} aria-label={theme === "light" ? "切换到深色主题" : "切换到浅色主题"}>
            {theme === "light" ? <WeatherMoon20Regular aria-hidden /> : <WeatherSunny20Regular aria-hidden />}
            {theme === "light" ? "深色外观" : "浅色外观"}
          </button>
        </div>
      </nav>

      <div className="main-col">
        {demo.error && <div style={{ padding: "0 16px" }}><Notice tone="warn" title={demo.error} /></div>}
        {demoOnly ? <main className="page"><h1 className="page-h1">这项体验尚未接入真实数据</h1><p className="page-sub">可以回到本机看板管理真实记录，或切换到演示体验。</p><Link className="btn btn-primary" href="/dashboard">打开本机看板</Link><button className="btn btn-secondary" onClick={() => demo.setMode("demo")}>切换到演示</button></main> : children}
        <nav className="bottom-nav" aria-label="主导航">
          <div className="bottom-nav-inner">
            {TABS.map(({ href, label, icon: Icon }) => (
              <button key={href} className={`tab-item ${isActive(href) ? "active" : ""}`}
                onClick={() => router.push(legacy ? `${href}?mode=real` : href)} aria-current={isActive(href) ? "page" : undefined}>
                <Icon aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}

export { DemoBadge };
