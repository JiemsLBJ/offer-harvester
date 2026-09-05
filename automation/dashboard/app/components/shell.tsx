"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Briefcase24Regular,
  DataTrending24Regular,
  DatabaseSearch24Regular,
  Pulse24Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from "@fluentui/react-icons";
import { useTheme } from "@/app/lib/theme";

const PRIVATE_LINKS = [
  { href: "/dashboard", label: "总览", icon: DataTrending24Regular },
  { href: "/dashboard/pipeline", label: "投递管线", icon: Briefcase24Regular },
  { href: "/dashboard/requirements", label: "资料缺口", icon: DatabaseSearch24Regular },
  { href: "/dashboard/sources", label: "来源监控", icon: Pulse24Regular },
];

export function SiteNav() {
  const pathname = usePathname();
  const { theme, toggle } = useTheme();
  const isPrivate = pathname.startsWith("/dashboard");
  return (
    <header className="site-nav">
      <div className="site-nav-inner">
        <Link href="/jobs" className="brand" aria-label="Offer Harvester 岗位发现">
          <span className="brand-mark" aria-hidden>职</span>
          Offer Harvester
        </Link>
        <nav className="nav-links" aria-label="站点导航">
          <Link href="/jobs" className={`nav-link ${!isPrivate ? "active" : ""}`}>
            岗位发现
          </Link>
          <Link href="/dashboard" className={`nav-link ${isPrivate ? "active" : ""}`}>
            投递看板
          </Link>
        </nav>
        <span className="nav-spacer" />
        <button
          className="nav-link"
          onClick={toggle}
          aria-label={theme === "light" ? "切换到深色主题" : "切换到浅色主题"}
          title="切换主题"
        >
          {theme === "light" ? <WeatherMoon20Regular /> : <WeatherSunny20Regular />}
        </button>
      </div>
    </header>
  );
}

export function PrivateTabs() {
  const pathname = usePathname();
  return (
    <nav className="nav-links" aria-label="看板分区" style={{ marginBottom: 14 }}>
      {PRIVATE_LINKS.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className={`nav-link ${pathname === href ? "active" : ""}`}>
          <Icon style={{ verticalAlign: "-4px", marginRight: 4 }} />
          {label}
        </Link>
      ))}
    </nav>
  );
}
