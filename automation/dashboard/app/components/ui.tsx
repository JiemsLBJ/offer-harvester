"use client";

// 基础 UI 组件（D1）：一个任务区域只有一个最突出的主操作；
// 状态用文字表达，不只靠颜色；触控目标 ≥44px。

import { useEffect, useRef } from "react";

export function StatusPill({ tone, children }: { tone: "open" | "warn" | "danger" | "accent" | "neutral" | "star"; children: React.ReactNode }) {
  const cls = { open: "pill-open", warn: "pill-warn", danger: "pill-danger", accent: "pill-accent", neutral: "pill-neutral", star: "pill-star" }[tone];
  return <span className={`pill ${cls}`}>{children}</span>;
}

export function Section({ title, action, children, subtitle }: {
  title: string; action?: React.ReactNode; subtitle?: string; children: React.ReactNode;
}) {
  return (
    <section className="section" aria-label={title}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 12, marginBottom: 12 }}>
        <div>
          <h2 className="section-h2">{title}</h2>
          {subtitle && <p className="muted" style={{ margin: "2px 0 0" }}>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Card({ children, onClick, ariaLabel }: { children: React.ReactNode; onClick?: () => void; ariaLabel?: string }) {
  if (onClick) {
    return (
      <div className="card card-press" onClick={onClick} role="button" tabIndex={0} aria-label={ariaLabel}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}>
        {children}
      </div>
    );
  }
  return <div className="card">{children}</div>;
}

export function Notice({ tone, title, children, detail, actions }: {
  tone: "warn" | "danger" | "info"; title: string; children?: React.ReactNode;
  detail?: string; actions?: React.ReactNode;
}) {
  const icon = tone === "danger" ? "⚠" : tone === "warn" ? "…" : "ℹ";
  return (
    <div className={`notice notice-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <span aria-hidden style={{ fontWeight: 700 }}>{icon}</span>
      <div className="notice-body">
        <b>{title}</b>
        {children && <div className="notice-detail">{children}</div>}
        {detail && (
          <details>
            <summary>查看详情</summary>
            <span>{detail}</span>
          </details>
        )}
        {actions && <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>{actions}</div>}
      </div>
    </div>
  );
}

export function EmptyState({ title, children, actions, icon = "🌤" }: {
  title: string; children?: React.ReactNode; actions?: React.ReactNode; icon?: string;
}) {
  return (
    <div className="empty">
      <span className="empty-icon" aria-hidden style={{ fontSize: 34 }}>{icon}</span>
      <b style={{ fontSize: 16 }}>{title}</b>
      {children && <span style={{ maxWidth: 420 }}>{children}</span>}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div className="skeleton" role="status" aria-label="正在加载">{Array.from({ length: rows }, (_, i) => <span key={i} />)}</div>;
}

/** 不定进度：来自真实阶段事件，不用假百分比 */
export function ActivityLine({ label }: { label: string }) {
  return (
    <span style={{ display: "inline-flex", gap: 10, alignItems: "center", color: "var(--accent-strong)", fontWeight: 600, fontSize: 14.5 }}>
      <span className="activity-dots" aria-hidden><i /><i /><i /></span>
      {label}
    </span>
  );
}

export function Sheet({ open, onClose, title, children, footer }: {
  open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    trigger.current = document.activeElement as HTMLElement;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      trigger.current?.focus();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 className="h3" style={{ fontSize: 18 }}>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">×</button>
        </div>
        {children}
        {footer && <div style={{ display: "flex", gap: 10, marginTop: 18 }}>{footer}</div>}
      </div>
    </div>
  );
}

export function DemoBadge({ note }: { note?: string }) {
  return <span className="demo-pill" title={note ?? "演示数据：仅存在于本浏览器中，不会触达真实招聘网站"}>演示</span>;
}

export function CtaBar({ children }: { children: React.ReactNode }) {
  return <div className="cta-bar">{children}</div>;
}
