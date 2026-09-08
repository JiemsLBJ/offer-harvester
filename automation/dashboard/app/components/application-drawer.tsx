"use client";

import { useEffect, useRef } from "react";
import { Button, Input, Select, Textarea } from "@fluentui/react-components";
import { api } from "@/app/lib/api";
import { portalLabel, shortDate, statusLabel, STATUS_OPTIONS } from "@/app/lib/format";
import type { Application } from "@/app/lib/types";

export function ApplicationDrawer({ application, busy, onClose, onChange, onSave }: {
  application: Application;
  busy: boolean;
  onClose: () => void;
  onChange: (app: Application) => void;
  onSave: () => void;
}) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement;
    drawerRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previouslyFocused.current?.focus();
    };
  }, []);

  const set = (key: keyof Application, value: string | string[]) =>
    onChange({ ...application, [key]: value });

  return (
    <div
      className="drawer-layer"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="申请详情" ref={drawerRef} tabIndex={-1}>
        <header>
          <div>
            <span className="source-tag">{portalLabel(application.portal)}</span>
            <h2 style={{ margin: "6px 0 2px", fontSize: 17 }}>{application.company}</h2>
            <p style={{ margin: 0, color: "var(--text-muted)", fontSize: 13.5 }}>{application.title}</p>
          </div>
          <button className="close-button" onClick={onClose} aria-label="关闭">×</button>
        </header>
        <div className="drawer-body">
          <label className="field-label">
            当前状态（看板手工修改不会触发任何外部提交；手工标记在时间线记录 user_reported）
            <Select
              value={application.status}
              onChange={(event) => set("status", (event.target as HTMLSelectElement).value)}
            >
              {STATUS_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <label className="field-label">行业
              <Input value={application.sector} onChange={(_, d) => set("sector", d.value)} />
            </label>
            <label className="field-label">岗位类型
              <Input value={application.role_type} onChange={(_, d) => set("role_type", d.value)} />
            </label>
            <label className="field-label">地点
              <Input value={application.location} onChange={(_, d) => set("location", d.value)} />
            </label>
            <label className="field-label">截止日期
              <Input type="date" value={application.deadline?.slice(0, 10) || ""} onChange={(_, d) => set("deadline", d.value)} />
            </label>
          </div>
          <label className="field-label">标签
            <Input
              value={application.tags.join(", ")}
              placeholder="例如：高优先级, 数据分析, 上海"
              onChange={(_, d) => set("tags", d.value.split(/[,，]/).map((t) => t.trim()).filter(Boolean))}
            />
          </label>
          <label className="field-label">下一步
            <Input value={application.next_action} placeholder="例如：周三准备一面" onChange={(_, d) => set("next_action", d.value)} />
          </label>
          <label className="field-label">下一步日期
            <Input type="date" value={application.next_action_date?.slice(0, 10) || ""} onChange={(_, d) => set("next_action_date", d.value)} />
          </label>
          <label className="field-label">联系人
            <Input value={application.contact_person} onChange={(_, d) => set("contact_person", d.value)} />
          </label>
          <label className="field-label">私人备注
            <Textarea resize="vertical" value={application.notes} onChange={(_, d) => set("notes", d.value)} />
          </label>

          <section aria-label="材料与回执" style={{ fontSize: 13, color: "var(--text-muted)", display: "grid", gap: 4 }}>
            <span>绑定简历：{application.resume || "未提供"}</span>
            <span>回执：{application.receipt || "未提供"}</span>
            {application.error && <span>最近问题：{application.error}</span>}
            {application.job_id && (
              <a href={`/jobs/${application.job_id}`} target="_blank" rel="noreferrer">查看岗位目录</a>
            )}
          </section>

          <section aria-label="状态时间线">
            <h3 style={{ fontSize: 13.5, margin: "4px 0" }}>时间线</h3>
            {(application.events || []).length ? (
              <ul className="timeline">
                {[...(application.events || [])].reverse().map((event, index) => (
                  <li key={index}>
                    <time>{event.created_at}{event.note ? ` · ${event.note}` : ""}</time>
                    {statusLabel(event.from_status) || "—"} → {statusLabel(event.to_status)}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="jd-missing" style={{ fontSize: 13 }}>暂无状态事件</span>
            )}
          </section>
        </div>
        <footer>
          <Button
            appearance="secondary"
            onClick={() => window.open(application.url, "_blank", "noopener,noreferrer")}
            disabled={!application.url}
          >
            打开岗位
          </Button>
          <Button appearance="primary" onClick={onSave} disabled={busy}>
            {busy ? "保存中" : "保存修改"}
          </Button>
        </footer>
      </aside>
    </div>
  );
}

export { api, shortDate };
