"use client";

// 服务状态：岗位来源的真实更新情况（接现有 /api/dashboard 的 source 部分）。
// 技术日志（运行计数、请求明细）折叠在「查看详情」里。

import Link from "next/link";
import { useEffect, useState } from "react";
import { useDemo } from "@/app/lib/demo/store";
import { Skeleton } from "@/app/components/ui";

interface JobSource {
  portal: string; name: string; category: string; enabled: boolean; mode: string;
  cadence: string; description: string; seen_count: number; health: string; message: string;
  last_run?: { finished_at: string; discovered_count: number; new_count: number; details?: { detail_requests?: number; detail_cache_hits?: number; failures?: number; truncated?: boolean; partial?: boolean } } | null;
}

const HEALTH: Record<string, { label: string; tone: string }> = {
  success: { label: "正常", tone: "pill-open" },
  historical: { label: "有历史数据", tone: "pill-neutral" },
  warning: { label: "部分网站暂时无法更新", tone: "pill-warn" },
  partial: { label: "部分完成", tone: "pill-warn" },
  error: { label: "抓取失败", tone: "pill-danger" },
  not_run: { label: "尚未运行", tone: "pill-neutral" },
  inactive: { label: "未接入", tone: "pill-neutral" },
};

export default function ServiceStatusPage() {
  const demo = useDemo();
  const [sources, setSources] = useState<JobSource[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("http://127.0.0.1:8765/api/dashboard")
      .then((r) => r.json())
      .then((data) => setSources(data.sources ?? []))
      .catch(() => setError("暂时无法连接本机数据服务"));
  }, []);

  return (
    <main className="page" style={{ maxWidth: 760 }}>
      <Link className="text-btn" style={{ marginLeft: -8 }} href="/me">‹ 返回我的</Link>
      <h1 className="page-h1" style={{ marginTop: 8, fontSize: 24 }}>服务状态</h1>
      <p className="page-sub">岗位从哪里来、最近一次更新是什么时候。这里展示的是真实来源状态。</p>

      {error && (
        <div className="notice notice-danger" role="alert"><span aria-hidden>⚠</span>
          <div className="notice-body"><b>暂时无法获取服务状态</b>
            <div className="notice-detail">{error}。岗位浏览与申请记录不受影响。</div></div></div>
      )}
      {!sources && !error && <div style={{ marginTop: 16 }}><Skeleton rows={4} /></div>}

      {sources && (
        <div className="card" style={{ marginTop: 16, padding: 0 }}>
          <div className="row-list">
            {sources.filter((s) => s.enabled).map((source) => {
              const health = HEALTH[source.health] ?? { label: source.health, tone: "pill-neutral" };
              return (
                <div className="row" key={source.portal} style={{ cursor: "default", alignItems: "flex-start" }}>
                  <span className="logo-badge" aria-hidden>{source.name.slice(0, 1)}</span>
                  <span className="row-main">
                    <span className="row-title" style={{ fontSize: 15 }}>
                      {source.name}
                      <span className={`pill ${health.tone}`}>{health.label}</span>
                    </span>
                    <span className="row-sub">
                      已收录 {source.seen_count} 个岗位
                      {source.last_run ? ` · 最近更新 ${source.last_run.finished_at?.slice(0, 16)}` : " · 尚未运行"}
                    </span>
                    {source.last_run && source.last_run.new_count > 0 && (
                      <span className="row-sub">最近一次新增 {source.last_run.new_count} 个岗位</span>
                    )}
                    {source.last_run?.details && (source.last_run.details.failures || source.last_run.details.partial || source.last_run.details.truncated) ? (
                      <details>
                        <summary className="text-btn" style={{ padding: "2px 0" }}>查看详情</summary>
                        <span className="tiny">
                          部分岗位信息更新中断（失败 {source.last_run.details.failures ?? 0}；
                          {source.last_run.details.partial ? " 部分完成；" : ""}
                          {source.last_run.details.truncated ? " 本轮未覆盖全部岗位；" : ""}
                          之前收录的岗位仍可浏览和申请。
                        </span>
                      </details>
                    ) : null}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <p className="tiny" style={{ marginTop: 14 }}>
        刷新来源由本机服务按计划进行，不需要你操作。演示模式下本页展示的仍是本机真实服务状态。
        {demo.mode === "demo" && " （演示数据与本页无关，仅存在于浏览器中。）"}
      </p>
    </main>
  );
}
