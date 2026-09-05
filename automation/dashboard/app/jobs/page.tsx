"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryParams } from "@/app/lib/use-query";
import { Input, Select, Spinner } from "@fluentui/react-components";
import { Search24Regular } from "@fluentui/react-icons";
import { api } from "@/app/lib/api";
import { portalLabel } from "@/app/lib/format";
import { JobActions, JobDetailBody, StateBadge } from "@/app/components/job-detail";
import type { JobListResponse, PrivateJob, PublicJob } from "@/app/lib/types";

const PAGE_SIZE = 30;
const SORTS = [
  ["recent", "最新发现"],
  ["deadline", "截止优先"],
  ["salary", "薪资优先"],
] as const;

function JobsPage() {
  const router = useRouter();
  const params = useQueryParams();
  const [data, setData] = useState<JobListResponse | null>(null);
  const [selected, setSelected] = useState<PublicJob | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState(params.get("q") || "");
  const requestId = useRef(0);

  const q = params.get("q") || "";
  const location = params.get("location") || "";
  const provider = params.get("provider") || "";
  const workMode = params.get("work_mode") || "";
  const state = params.get("state") || "";
  const sort = params.get("sort") || "recent";
  const page = parseInt(params.get("page") || "1", 10) || 1;
  const selectedId = params.get("job") || "";

  const setParam = useCallback(
    (patch: Record<string, string>) => {
      const next = new URLSearchParams(params.toString());
      for (const [key, value] of Object.entries(patch)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      if (!("page" in patch)) next.delete("page");
      if (!("job" in patch)) next.delete("job");
      router.replace(`/jobs?${next.toString()}`, { scroll: false });
    },
    [params, router],
  );

  // 乱序保护：每次请求携带自增 id，旧响应丢弃。
  const loadList = useCallback(() => {
    const id = ++requestId.current;
    setLoading(true);
    api
      .jobs({ q, location, provider, work_mode: workMode, state, sort, page, per_page: PAGE_SIZE })
      .then((payload) => {
        if (id !== requestId.current) return;
        setData(payload);
        setError("");
      })
      .catch((err: unknown) => {
        if (id !== requestId.current) return;
        setError(err instanceof Error ? err.message : "无法连接本机数据服务");
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [q, location, provider, workMode, state, sort, page]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    setSearchInput(q);
  }, [q]);

  // 右侧详情：选中 id 变化时加载（公开详情 + 私人叠加尽力而为）。
  useEffect(() => {
    if (!selectedId) {
      setSelected(null);
      return;
    }
    let active = true;
    api
      .job(selectedId)
      .then(async (job: PublicJob) => {
        if (!active) return;
        try {
          const priv = await api.privateJob(selectedId);
          setSelected({ ...job, decision: priv.decision } as PublicJob & { decision?: PrivateJob["decision"] });
        } catch {
          setSelected(job); // 公开模式或私人接口不可用时仍展示公开详情
        }
      })
      .catch(() => {
        if (active) setSelected(null);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const facets = data?.facets || {};
  const totalPages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <main className="page-wrap">
      <h1 className="page-title">岗位发现</h1>
      <p className="page-sub">来自实习僧、腾讯、德勤 Hotjob、LinkedIn、FreeHire 与公司官网的真实公开岗位；详情缓存增量更新。</p>

      <div className="filter-bar" role="search">
        <div className="filter-input" style={{ flex: "2 1 260px", display: "flex", gap: 6 }}>
          <Input
            value={searchInput}
            onChange={(_, d) => setSearchInput(d.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") setParam({ q: searchInput.trim() });
            }}
            placeholder="搜索岗位、公司或 JD 关键词（中文可用）"
            aria-label="搜索岗位"
            contentBefore={<Search24Regular />}
            style={{ minWidth: 220 }}
          />
        </div>
        <Select value={location} onChange={(_, d) => setParam({ location: d.value })} aria-label="城市筛选">
          <option value="">全部城市</option>
          {(facets.location || []).map((f) => (
            <option key={f.value} value={f.value}>{f.value} ({f.count})</option>
          ))}
        </Select>
        <Select value={provider} onChange={(_, d) => setParam({ provider: d.value })} aria-label="来源筛选">
          <option value="">全部来源</option>
          {(facets.provider || []).map((f) => (
            <option key={f.value} value={f.value}>{portalLabel(f.value)} ({f.count})</option>
          ))}
        </Select>
        <Select value={workMode} onChange={(_, d) => setParam({ work_mode: d.value })} aria-label="工作模式">
          <option value="">全部模式</option>
          {(facets.work_mode || []).map((f) => (
            <option key={f.value} value={f.value}>{f.value} ({f.count})</option>
          ))}
        </Select>
        <Select value={state} onChange={(_, d) => setParam({ state: d.value })} aria-label="在招状态">
          <option value="">在招+过期</option>
          <option value="open">仅在招</option>
          <option value="expired">仅过期</option>
          <option value="closed">已关闭</option>
        </Select>
        <Select value={sort} onChange={(_, d) => setParam({ sort: d.value })} aria-label="排序">
          {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          <strong>暂时无法读取岗位：</strong><span>{error}</span>
          <button onClick={loadList}>重试</button>
        </div>
      )}

      <div className="jobs-layout">
        <section className="jobs-list-col" aria-label="岗位列表">
          <div className="panel">
            <div className="panel-heading">
              <h2>{data ? `${data.total} 个岗位` : "加载中"}</h2>
              <span className="page-sub" style={{ margin: 0 }}>
                {data && data.total > PAGE_SIZE ? `第 ${page} / ${totalPages} 页` : ""}
              </span>
            </div>
            {loading && !data && (
              <div className="skeleton" style={{ padding: 16 }} aria-label="正在读取岗位">
                {[1, 2, 3, 4, 5].map((i) => <span key={i} />)}
              </div>
            )}
            {loading && data && (
              <div style={{ display: "flex", justifyContent: "center", padding: 8 }}>
                <Spinner size="tiny" aria-label="刷新中" />
              </div>
            )}
            {data && data.items.length === 0 && !loading && (
              <div className="empty-state">
                <span>没有匹配的岗位。调整关键词或筛选条件，或先从来源页刷新一次抓取。</span>
              </div>
            )}
            {data && (
              <div className="job-list">
                {data.items.map((job) => (
                  <button
                    key={job.job_id}
                    className={`job-row ${selectedId === job.job_id ? "selected" : ""}`}
                    onClick={() => setParam({ job: job.job_id })}
                    aria-current={selectedId === job.job_id}
                  >
                    <span className="job-logo" aria-hidden>{(job.company || "?").slice(0, 1)}</span>
                    <span className="job-row-main">
                      <span className="job-row-title">{job.title || "未提供岗位名"}</span>
                      <span className="job-row-company">{job.company || "未提供公司"}</span>
                      <span className="job-row-meta">
                        <span>{job.location || "地点未提供"}</span>
                        {job.posted_date && <span>发布 {job.posted_date}</span>}
                        {job.deadline_date && <span>截止 {job.deadline_date}</span>}
                      </span>
                    </span>
                    <span className="job-row-side">
                      {job.salary_raw && <span className="job-row-salary">{job.salary_raw}</span>}
                      <StateBadge state={job.state} />
                    </span>
                  </button>
                ))}
              </div>
            )}
            {totalPages > 1 && (
              <div style={{ display: "flex", gap: 8, justifyContent: "center", padding: 12 }}>
                <button
                  className="filter-chip"
                  disabled={page <= 1}
                  onClick={() => setParam({ page: String(page - 1) })}
                >
                  上一页
                </button>
                <span className="source-tag">{page} / {totalPages}</span>
                <button
                  className="filter-chip"
                  disabled={page >= totalPages}
                  onClick={() => setParam({ page: String(page + 1) })}
                >
                  下一页
                </button>
              </div>
            )}
          </div>
        </section>

        <section className="jobs-detail-col" aria-label="岗位详情">
          <div className="panel">
            {selected ? (
              <>
                <JobDetailBody job={selected} />
                <JobActions
                  job={selected}
                  isPrivate={"decision" in selected}
                  onChanged={loadList}
                />
              </>
            ) : (
              <div className="empty-state">
                <span>从左侧选择一个岗位查看详情、收藏或加入准备队列。</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

export default function Page() {
  return <JobsPage />;
}
