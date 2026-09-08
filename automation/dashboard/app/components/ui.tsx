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
  const sheetRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  // 只在开关变化时处理焦点：回调更新不重新抢焦点（R08）
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    triggerRef.current = document.activeElement as HTMLElement;
    const sheet = sheetRef.current;
    const focusables = () => {
      if (!sheet) return [] as HTMLElement[];
      return Array.from(sheet.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      )).filter((el) => el.offsetParent !== null || el === document.activeElement);
    };
    const first = focusables()[0];
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== "Tab") return;
      const list = focusables();
      if (!list.length) return;
      const firstEl = list[0];
      const lastEl = list[list.length - 1];
      if (e.shiftKey && (document.activeElement === firstEl || !sheet?.contains(document.activeElement))) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (document.activeElement === lastEl || !sheet?.contains(document.activeElement))) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.body.classList.add("sheet-open");
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.body.classList.remove("sheet-open");
      document.removeEventListener("keydown", onKey, true);
      triggerRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={sheetRef} tabIndex={-1}>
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
