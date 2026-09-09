"use client";

// 真实投递看板（保留入口，R03）：读取本机真实申请记录（/api/dashboard），
// 支持原有的关键操作：状态修改（同步回 tracker）、下一步/备注编辑、同步本机记录。
// 新的消费级四入口在 /today /jobs /applications /me（默认演示模式）。

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/app/lib/api";
import { Sheet, StatusPill, Skeleton } from "@/app/components/ui";
import { STATUS_OPTIONS, statusLabel } from "@/app/lib/format";

interface App {
  id: string; portal: string; company: string; title: string; url: string;
  status: string; next_action: string; next_action_date: string; notes: string;
  tags: string[]; resume: string; updated_at: string;
  events?: Array<{ from_status: string; to_status: string; note: string; created_at: string }>;
}

interface Payload {
  applications: App[];
  summary: { total: number; applied: number; interview: number; offer: number; missing_fields: number };
}

const TABS = [
  { key: "all", label: "全部" },
  { key: "active", label: "推进中", match: ["discovered", "drafted", "blocked", "filled", "cancelled", "submission_unknown"] },
  { key: "applied", label: "已投递", match: ["applied"] },
  { key: "later", label: "面试及结果", match: ["interview", "offer", "hired", "rejected", "no_response", "offer_declined", "withdrawn"] },
] as const;

export default function RealDashboardPage() {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("all");
  const [selected, setSelected] = useState<App | null>(null);

  const load = useCallback(async () => {
    try {
      setPayload(await api.dashboard());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法连接本机数据服务");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const call = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await load(); } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally { setBusy(false); }
  }, [load]);

  const apps = payload?.applications ?? [];
  const def = TABS.find((t) => t.key === tab)!;
  const match = "match" in def ? def.match : undefined;
  const filtered = match ? apps.filter((a) => (match as readonly string[]).includes(a.status)) : apps;

  return (
    <main className="page" style={{ maxWidth: 900 }}>
      <p className="page-sub" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <StatusPill tone="neutral">真实数据 · 本机</StatusPill>
        <span>查看申请记录，更新下一步与备注。</span>
      </p>
      <h1 className="page-h1">投递看板（真实）</h1>
      <nav aria-label="本机管理" style={{ display: "flex", gap: 12, flexWrap: "wrap", margin: "12px 0" }}>
        <Link className="text-btn" href="/dashboard/pipeline">申请与任务</Link>
        <Link className="text-btn" href="/dashboard/requirements">资料缺口</Link>
        <Link className="text-btn" href="/dashboard/sources">来源与刷新</Link>
      </nav>

      {error && (
        <div className="notice notice-danger" role="alert"><span aria-hidden>⚠</span>
          <div className="notice-body"><b>无法连接本机数据服务</b>
            <div className="notice-detail">{error}</div></div></div>
      )}

      {!payload && !error && <div style={{ marginTop: 16 }}><Skeleton rows={4} /></div>}

      {payload && (
        <>
          <div className="metric-strip" style={{ marginTop: 16 }}>
            <span className="metric"><span>全部</span><strong className="num">{payload.summary.total}</strong></span>
            <span className="metric"><span>已投递</span><strong className="num">{payload.summary.applied}</strong></span>
            <span className="metric"><span>面试</span><strong className="num">{payload.summary.interview}</strong></span>
            <span className="metric"><span>Offer</span><strong className="num">{payload.summary.offer}</strong></span>
            <span className="metric"><span>资料缺口</span><strong className="num">{payload.summary.missing_fields}</strong></span>
          </div>

          <div role="tablist" aria-label="看板分类" style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "8px 0 14px" }}>
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key}
                className={`pill ${tab === t.key ? "pill-accent" : "pill-neutral"}`}
                style={{ cursor: "pointer", border: "none", minHeight: 36 }}
                onClick={() => setTab(t.key)}>{t.label}</button>
            ))}
            <button className="btn btn-secondary" style={{ marginLeft: "auto", minHeight: 36 }} disabled={busy}
              onClick={() => void call(() => api.syncLocal())}>同步本机记录</button>
          </div>

          <div className="card" style={{ padding: 0 }}>
            <div className="row-list">
              {filtered.map((app) => (
                <button className="row" key={app.id} onClick={() => setSelected(app)}>
                  <span className="logo-badge" aria-hidden>{app.company.slice(0, 1)}</span>
                  <span className="row-main">
                    <span className="row-title" style={{ fontSize: 15 }}>
                      {app.company} · {app.title}
                      <StatusPill tone={app.status === "applied" ? "open" : "neutral"}>{statusLabel(app.status)}</StatusPill>
                    </span>
                    <span className="row-sub">{app.portal || "手工记录"} · 更新于 {app.updated_at}</span>
                  </span>
                  <span aria-hidden style={{ color: "var(--text-3)" }}>›</span>
                </button>
              ))}
              {!filtered.length && <div className="empty">这个分类暂无记录。</div>}
            </div>
          </div>
        </>
      )}

      {selected && (
        <Sheet open onClose={() => setSelected(null)} title={`${selected.company} · ${selected.title}`}>
          <RealAppEditor app={selected} busy={busy} onSaved={(app) => { setSelected(app); void load(); }} call={call} />
        </Sheet>
      )}
    </main>
  );
}

function RealAppEditor({ app, busy, onSaved, call }: {
  app: App; busy: boolean; onSaved: (app: App) => void; call: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const [draft, setDraft] = useState(app);
  const set = (key: keyof App, value: string | string[]) => setDraft({ ...draft, [key]: value } as App);
  return (
    <div>
      <div className="field">
        <label htmlFor="rd-status">状态（会同步回本机追踪表；不会触发任何网站提交）</label>
        <select id="rd-status" className="select" value={draft.status}
          onChange={(e) => set("status", (e.target as HTMLSelectElement).value)}>
          {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="rd-next">下一步</label>
        <input id="rd-next" className="input" value={draft.next_action} onChange={(e) => set("next_action", e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="rd-date">下一步日期</label>
        <input id="rd-date" className="input" type="date" value={draft.next_action_date?.slice(0, 10) || ""} onChange={(e) => set("next_action_date", e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="rd-notes">备注</label>
        <textarea id="rd-notes" className="textarea" value={draft.notes} onChange={(e) => set("notes", e.target.value)} />
      </div>
      {draft.events && draft.events.length > 0 && (
        <details>
          <summary className="text-btn" style={{ padding: 0 }}>状态时间线</summary>
          <ul className="timeline" style={{ marginTop: 8 }}>
            {[...draft.events].reverse().map((e, i) => (
              <li key={i} className="done"><time>{e.created_at}</time>{e.from_status || "—"} → {e.to_status}</li>
            ))}
          </ul>
        </details>
      )}
      <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
        {draft.url && <button className="btn btn-secondary" onClick={() => window.open(draft.url, "_blank", "noopener,noreferrer")}>打开岗位</button>}
        <button className="btn btn-primary" disabled={busy}
          onClick={() => void call(async () => {
            const result = await api.updateApplication(draft.id, {
              status: draft.status, next_action: draft.next_action,
              next_action_date: draft.next_action_date, notes: draft.notes,
            });
            onSaved((result as unknown as { application: App }).application);
          })}>
          {busy ? "保存中" : "保存修改"}
        </button>
      </div>
    </div>
  );
}
