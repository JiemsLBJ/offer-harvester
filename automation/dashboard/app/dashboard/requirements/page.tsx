"use client";

import { useMemo, useState } from "react";
import { Button, Input } from "@fluentui/react-components";
import { api } from "@/app/lib/api";
import { portalLabel } from "@/app/lib/format";
import { PrivateTabs } from "@/app/components/shell";
import { useDashboard } from "@/app/components/dashboard-shared";
import type { Requirement } from "@/app/lib/types";

const GAP_STATUSES = new Set(["missing", "unmapped", "manual_sensitive"]);

function requirementLabel(value: string): string {
  return ({
    missing: "待补资料", unmapped: "待建立映射", manual_sensitive: "每次人工填写",
    covered: "已补齐", manual: "仅人工填写", ignored: "已忽略", observed: "已观察",
  } as Record<string, string>)[value] || value;
}

function Requirements() {
  const { payload, error, busy, load, call } = useDashboard();
  const [scope, setScope] = useState<"gaps" | "done" | "all">("gaps");
  const [selected, setSelected] = useState<Requirement | null>(null);
  const [profilePath, setProfilePath] = useState("");
  const [answer, setAnswer] = useState("");

  const visible = useMemo(() => {
    const items = payload?.requirements || [];
    if (scope === "gaps") return items.filter((item) => GAP_STATUSES.has(item.resolution_status));
    if (scope === "done") return items.filter((item) => ["covered", "manual", "ignored"].includes(item.resolution_status));
    return items;
  }, [payload, scope]);

  if (error) {
    return (
      <main className="page-wrap">
        <PrivateTabs />
        <div className="error-banner" role="alert"><strong>无法连接本机数据服务：</strong><span>{error}</span><button onClick={() => void load()}>重试</button></div>
      </main>
    );
  }
  if (!payload) {
    return <main className="page-wrap"><PrivateTabs /><div className="skeleton">{[1, 2, 3].map((i) => <span key={i} />)}</div></main>;
  }

  const openRequirement = (item: Requirement) => {
    setSelected(item);
    setProfilePath(item.profile_path || `form_answers.${item.field_key}`);
    setAnswer("");
  };

  const resolve = async (action: "save" | "manual" | "ignored" | "missing") => {
    if (!selected) return;
    let value: string | number = answer;
    if (selected.data_type === "number" && answer !== "") value = Number(answer);
    await call(() => api.resolveRequirement(selected.id, { action, profile_path: profilePath, value }));
    setSelected(null);
  };

  const sensitive = selected?.sensitive || selected?.resolution_status === "manual_sensitive";

  return (
    <main className="page-wrap">
      <PrivateTabs />
      <h1 className="page-title">资料缺口</h1>
      <p className="page-sub">
        表单学习只保存字段结构、不保存输入值。普通事实补充一次即可复用；
        <strong>敏感字段（如证件号）永不落盘</strong>，只在单次投递时人工填写。
      </p>

      <div className="filter-bar" role="tablist" aria-label="资料缺口范围">
        {([["gaps", "待处理"], ["done", "已处理"], ["all", "全部字段"]] as const).map(([value, label]) => (
          <button key={value} className={`filter-chip ${scope === value ? "active" : ""}`} onClick={() => setScope(value)} role="tab" aria-selected={scope === value}>
            {label}
          </button>
        ))}
      </div>

      <div className="job-list panel">
        {visible.map((item) => (
          <button className="job-row" key={item.id} onClick={() => openRequirement(item)}>
            <span className="job-logo" aria-hidden>{portalLabel(item.portal).slice(0, 1)}</span>
            <span className="job-row-main">
              <span className="job-row-title">{item.label} {item.required && <span className="badge badge-expired">必填</span>}</span>
              <span className="job-row-company">
                {item.last_issue || (item.profile_path ? `档案路径：${item.profile_path}` : "尚未映射到结构化档案")}
              </span>
              <span className="job-row-meta">
                <span>{portalLabel(item.portal)}</span>
                <span>{requirementLabel(item.resolution_status)}</span>
                <span>{item.occurrences || 1} 个岗位出现</span>
              </span>
            </span>
          </button>
        ))}
        {!visible.length && (
          <div className="empty-state">
            <span>{scope === "gaps" ? "当前没有未处理的资料缺口。" : "还没有符合条件的字段记录。"}</span>
          </div>
        )}
      </div>

      {selected && (
        <div
          className="drawer-layer"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelected(null);
          }}
        >
          <aside className="drawer" role="dialog" aria-modal="true" aria-label="补充表单资料">
            <header>
              <div>
                <span className="source-tag">{portalLabel(selected.portal)}</span>
                <h2 style={{ margin: "6px 0 2px", fontSize: 16 }}>{selected.label}</h2>
                <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13 }}>
                  {selected.sample_context?.[0]?.company
                    ? `${selected.sample_context[0].company} ${selected.sample_context[0].title || ""}`
                    : "跨站表单学习记录"}
                </p>
              </div>
              <button className="close-button" onClick={() => setSelected(null)} aria-label="关闭">×</button>
            </header>
            <div className="drawer-body">
              <div className={`badge ${sensitive ? "badge-expired" : "badge-neutral"}`}>{requirementLabel(selected.resolution_status)}</div>
              {sensitive ? (
                <p style={{ fontSize: 13.5, color: "var(--text-muted)" }}>
                  该字段涉及敏感信息，不会写入任何文件。需要时只在单次投递的浏览器中人工输入一次。
                </p>
              ) : (
                <>
                  <label className="field-label">档案路径
                    <Input value={profilePath} onChange={(_, d) => setProfilePath(d.value)} />
                  </label>
                  <label className="field-label">补充内容
                    <Input
                      type={selected.data_type === "date" ? "date" : selected.data_type === "number" ? "number" : "text"}
                      value={answer}
                      onChange={(_, d) => setAnswer(d.value)}
                    />
                  </label>
                  <small style={{ color: "var(--text-faint)", fontSize: 12 }}>
                    内容只保存在本机补充档案中；保存后学习状态更新为「已补齐」。
                  </small>
                </>
              )}
            </div>
            <footer>
              {selected.resolution_status === "covered" ? (
                <Button size="small" onClick={() => void resolve("missing")} disabled={busy}>重新处理</Button>
              ) : (
                <>
                  <Button size="small" onClick={() => void resolve("ignored")} disabled={busy}>忽略</Button>
                  <Button size="small" onClick={() => void resolve("manual")} disabled={busy}>以后仅手动</Button>
                  {!sensitive && (
                    <Button size="small" appearance="primary" disabled={busy || !answer.trim() || !profilePath.trim()} onClick={() => void resolve("save")}>
                      保存并学习
                    </Button>
                  )}
                </>
              )}
            </footer>
          </aside>
        </div>
      )}
    </main>
  );
}

export default function Page() {
  return <Requirements />;
}
