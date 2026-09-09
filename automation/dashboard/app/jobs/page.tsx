"use client";

// 找工作：搜索 + 常用筛选 + 岗位卡片。
// 演示模式用本地虚构数据；真实模式接现有公开接口（统一 API 客户端）。
// URL（q/city/type/fav）为条件的唯一来源：直达、刷新、返回保持一致（R10）。

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search20Regular } from "@fluentui/react-icons";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_JOBS, type DemoJob } from "@/app/lib/demo/data";
import { JobCard } from "@/app/components/job-card";
import { useQueryParams } from "@/app/lib/use-query";
import { api } from "@/app/lib/api";
import { Card, DemoBadge, EmptyState, Sheet, Skeleton } from "@/app/components/ui";

const EMPLOYMENT_TYPES = ["全部", "实习", "应届", "社招"];

interface RealJob {
  job_id: string; company: string; title: string; location: string;
  salary_raw: string | null; first_seen_at: string; state: string;
}

export default function JobsPage() {
  const demo = useDemo();
  const router = useRouter();

  // ---- URL 为唯一事实源（useQueryParams：不经过 Suspense，无双渲染残留）----
  const params = useQueryParams();
  const urlQ = params.get("q") ?? "";
  const [searchDraft, setSearchDraft] = useState(urlQ);
  useEffect(() => { setSearchDraft(urlQ); }, [urlQ]);
  const city = params.get("city") ?? "";
  const empType = params.get("type") ?? "全部";
  const favOnly = params.get("fav") === "1";
  const q = urlQ;
  const setQ = (value: string) => pushUrl({ q: value || null, page: null });
  const setCity = (value: string) => pushUrl({ city: value || null, page: null });
  const setEmpType = (value: string) => pushUrl({ type: value === "全部" ? null : value });
  const setFavOnly = (value: boolean) => pushUrl({ fav: value ? "1" : null });
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreSalary, setMoreSalary] = useState(false);
  const [moreDays, setMoreDays] = useState(false);

  const pushUrl = (over: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(over)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const target = next.toString();
    router.replace(target ? `/jobs?${target}` : "/jobs", { scroll: false });
  };

  // ---- 真实模式数据（乱序保护；统一 API 客户端，含 NEXT_PUBLIC_API_BASE）----
  const [realJobs, setRealJobs] = useState<RealJob[] | null>(null);
  const [realError, setRealError] = useState("");
  const [realLoading, setRealLoading] = useState(false);
  const [realTotal, setRealTotal] = useState(0);
  const realPage = Math.max(1, Number(params.get("page")) || 1);
  const requestId = useRef(0);
  useEffect(() => {
    if (demo.mode !== "real") return;
    const id = ++requestId.current;
    setRealLoading(true);
    const qs: Record<string, string> = { per_page: "30", page: String(realPage) };
    if (q) qs.q = q;
    if (city) qs.location = city;
    if (favOnly) qs.favorite = "1";
    (favOnly ? api.privateJobs(qs) : api.jobs(qs))
      .then((data) => { if (id === requestId.current) { setRealJobs((data as unknown as { items: RealJob[] }).items ?? []); setRealTotal(data.total); setRealError(""); } })
      .catch((err: unknown) => { if (id === requestId.current) setRealError(err instanceof Error ? err.message : "暂时无法连接本机数据服务"); })
      .finally(() => { if (id === requestId.current) setRealLoading(false); });
  }, [q, city, favOnly, realPage, demo.mode]);

  const demoJobs = useMemo(() => {
    let list = DEMO_JOBS;
    if (favOnly) list = list.filter((job) => demo.state.favorites.includes(job.id));
    return list.filter((job) => {
      if (q) {
        const needle = q.trim().toLowerCase();
        if (!`${job.title} ${job.company} ${job.workContent}`.toLowerCase().includes(needle)) return false;
      }
      if (city && job.location !== city) return false;
      if (empType !== "全部" && job.employmentType !== empType) return false;
      if (moreSalary && !job.salary) return false;
      if (moreDays && !/4|5/.test(job.workMode)) return false;
      return true;
    });
  }, [q, city, empType, moreSalary, moreDays, favOnly, demo.state.favorites]);

  const cities = demo.mode === "demo"
    ? Array.from(new Set(DEMO_JOBS.map((j) => j.location)))
    : Array.from(new Set((realJobs ?? []).map((j) => j.location).filter(Boolean)));

  return (
    <main className="page">
      <h1 className="page-h1">找工作</h1>
      <p className="page-sub">
        {demo.mode === "demo" ? <>帮你找岗位、准备简历和填写申请，每次提交由你确认。 <DemoBadge /></> : "正在浏览本机真实岗位库。"}
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, margin: "16px 0 14px" }}>
        <form role="search" onSubmit={(e) => { e.preventDefault(); setQ(searchDraft.trim()); }} style={{ display: "flex", gap: 8 }}>
          <div style={{ position: "relative", flex: 1 }}>
            <Search20Regular aria-hidden style={{ position: "absolute", left: 14, top: 14, color: "var(--text-3)" }} />
            <input
              className="input" style={{ paddingLeft: 44 }}
              placeholder="搜职位、公司或关键词"
              aria-label="搜职位、公司或关键词"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
            />
          </div>
          {q && <button type="button" className="btn btn-secondary" onClick={() => { setSearchDraft(""); setQ(""); }}>清除</button>}
        </form>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" style={{ width: "auto", minWidth: 120 }} aria-label="城市" value={city}
            onChange={(e) => setCity(e.target.value)}>
            <option value="">全部城市</option>
            {Array.from(new Set([city, ...cities])).filter(Boolean).map((c) => <option key={c}>{c}</option>)}
          </select>
          {demo.mode === "demo" && <select className="select" style={{ width: "auto", minWidth: 120 }} aria-label="岗位类型" value={empType}
            onChange={(e) => setEmpType(e.target.value)}>
            {EMPLOYMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>}
          {demo.mode === "demo" && (
            <button
              className={`pill ${favOnly ? "pill-accent" : "pill-neutral"}`}
              style={{ border: "none", cursor: "pointer", minHeight: 44, fontSize: 13.5 }}
              aria-pressed={favOnly}
              onClick={() => setFavOnly(!favOnly)}
            >
              ♥ 收藏 · {demo.state.favorites.length}
            </button>
          )}
          {demo.mode === "demo" && <button className="btn btn-secondary" onClick={() => setMoreOpen(true)}>更多筛选</button>}
          {demo.mode === "real" && <button className="btn btn-secondary" aria-pressed={favOnly} onClick={() => pushUrl({ fav: favOnly ? null : "1", page: null })}>{favOnly ? "查看全部岗位" : "只看收藏"}</button>}
        </div>
      </div>

      {demo.mode === "real" && realError && (
        <div className="notice notice-danger" role="alert">
          <span aria-hidden>⚠</span>
          <div className="notice-body"><b>暂时无法加载岗位</b>
            <div className="notice-detail">{realError}。你的收藏和申请不受影响。</div></div>
        </div>
      )}
      {demo.mode === "real" && realLoading && <Skeleton rows={4} />}
      {demo.mode === "real" && realTotal > 30 && <div className="consumer-actions"><button className="btn btn-secondary" disabled={realPage <= 1 || realLoading} onClick={() => pushUrl({ page: String(realPage - 1) })}>上一页</button><span>第 {realPage} 页 · 共 {realTotal} 个岗位</span><button className="btn btn-secondary" disabled={realPage * 30 >= realTotal || realLoading} onClick={() => pushUrl({ page: String(realPage + 1) })}>下一页</button></div>}
      {demo.mode === "real" && !realLoading && realJobs !== null && (
        realJobs.length === 0 ? (
          <div className="card"><EmptyState icon="🔎" title="没有匹配的岗位"
            actions={<button className="btn btn-secondary" onClick={() => { setSearchDraft(""); pushUrl({ q: null, city: null }); }}>清除筛选</button>}>
            换个关键词，或先清除筛选条件。</EmptyState></div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {realJobs.map((job) => (
              <Card key={job.job_id} onClick={() => router.push(`/jobs/${job.job_id}`)} ariaLabel={`查看 ${job.company} ${job.title}`}>
                <div style={{ display: "flex", gap: 14 }}>
                  <span className="logo-badge" aria-hidden>{job.company.slice(0, 1)}</span>
                  <div className="row-main">
                    <div className="row-title">{job.title}</div>
                    <div className="row-sub">{job.company} · {job.location || "地点未提供"}</div>
                    <div className="tiny" style={{ marginTop: 6 }}>本机岗位库 · {job.first_seen_at?.slice(0, 10) || ""}</div>
                  </div>
                  <div className="row-side"><span className="salary">{job.salary_raw ?? "薪资未公布"}</span></div>
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {demo.mode === "demo" && (
        demoJobs.length === 0 ? (
          <div className="card">
            <EmptyState icon={favOnly ? "♥" : "🔎"} title={favOnly ? "还没有收藏的岗位" : "没有匹配的岗位"}
              actions={favOnly
                ? <button className="btn btn-secondary" onClick={() => setFavOnly(false)}>浏览全部岗位</button>
                : <button className="btn btn-secondary" onClick={() => { setSearchDraft(""); setMoreSalary(false); setMoreDays(false); pushUrl({ q: null, city: null, type: null }); }}>清除筛选</button>}>
              {favOnly ? "在岗位卡片上点 ♥ 即可收藏；收藏不代表准备或投递。" : "换个关键词，或先清除筛选条件。"}
            </EmptyState>
          </div>
        ) : (
          <div className="jobs-narrow" style={{ display: "grid", gap: 12 }}>
            {demoJobs.map((job: DemoJob) => <JobCard key={job.id} job={job} />)}
            <p className="tiny" style={{ textAlign: "center" }}>以上为演示数据：公司、岗位与匹配理由均为虚构示例。</p>
          </div>
        )
      )}

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="更多筛选"
        footer={<button className="btn btn-primary btn-block" onClick={() => setMoreOpen(false)}>应用筛选</button>}>
        <label className="check-row"><input type="checkbox" checked={moreSalary} onChange={(e) => setMoreSalary(e.target.checked)} />
          <span>只看公布了薪资的岗位</span></label>
        <label className="check-row"><input type="checkbox" checked={moreDays} onChange={(e) => setMoreDays(e.target.checked)} />
          <span>每周到岗 4 天以上</span></label>
        <p className="tiny">来源与办公方式筛选、更多排序将在后续版本提供。</p>
      </Sheet>
    </main>
  );
}
