"use client";

// 找工作：搜索框 + 常用筛选（手机只露出城市/岗位类型/更多筛选）+ 岗位卡片。
// 真实模式接现有 /api/jobs；演示模式用本地数据。

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search20Regular } from "@fluentui/react-icons";
import { useDemo } from "@/app/lib/demo/store";
import { DEMO_JOBS } from "@/app/lib/demo/data";
import { JobCard } from "@/app/components/job-card";
import { Card, EmptyState, Sheet, Skeleton } from "@/app/components/ui";

const EMPLOYMENT_TYPES = ["全部", "实习", "应届", "社招"];

export default function JobsPage() {
  return (
    <Suspense fallback={<main className="page"><Skeleton rows={4} /></main>}>
      <JobsContent />
    </Suspense>
  );
}

function JobsContent() {
  const demo = useDemo();
  const router = useRouter();
  const params = useSearchParams();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [city, setCity] = useState("");
  const [empType, setEmpType] = useState("全部");
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreSalary, setMoreSalary] = useState(false);
  const [moreDays, setMoreDays] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    const q = params.get("q") ?? "";
    setSearch(q);
    setQuery(q);
    setCity(params.get("city") ?? "");
    setEmpType(params.get("type") ?? "全部");
  }, [params]);

  // URL 同步：q/city/type 反映到地址栏，刷新与返回可用
  useEffect(() => {
    const desired = new URLSearchParams();
    if (query) desired.set("q", query);
    if (city) desired.set("city", city);
    if (empType !== "全部") desired.set("type", empType);
    const target = desired.toString();
    const current = window.location.search.replace(/^\?/, "");
    if (target !== current) {
      router.replace(target ? `/jobs?${target}` : "/jobs", { scroll: false });
    }
  }, [query, city, empType, router]);

  // 真实模式：从本机 API 加载（乱序保护）
  interface RealJob {
    job_id: string; company: string; title: string; location: string;
    salary_raw: string | null; first_seen_at: string; state: string;
  }
  const [realJobs, setRealJobs] = useState<RealJob[] | null>(null);
  const [realError, setRealError] = useState("");
  const [realLoading, setRealLoading] = useState(false);

  useEffect(() => {
    if (demo.mode !== "real") return;
    const id = ++requestId.current;
    setRealLoading(true);
    const qs = new URLSearchParams();
    if (query) qs.set("q", query);
    if (city) qs.set("location", city);
    fetch(`http://127.0.0.1:8765/api/jobs?per_page=30&${qs.toString()}`)
      .then((r) => r.json())
      .then((data) => { if (id === requestId.current) { setRealJobs(data.items ?? []); setRealError(""); } })
      .catch(() => { if (id === requestId.current) setRealError("暂时无法连接本机数据服务"); })
      .finally(() => { if (id === requestId.current) setRealLoading(false); });
  }, [query, city, demo.mode]);

  const demoJobs = useMemo(() => {
    return DEMO_JOBS.filter((job) => {
      if (query) {
        const needle = query.trim().toLowerCase();
        if (!`${job.title} ${job.company} ${job.workContent}`.toLowerCase().includes(needle)) return false;
      }
      if (city && job.location !== city) return false;
      if (empType !== "全部" && job.employmentType !== empType) return false;
      if (moreSalary && !job.salary) return false;
      if (moreDays && !/4|5/.test(job.workMode)) return false;
      return true;
    });
  }, [query, city, empType, moreSalary, moreDays]);

  const cities = demo.mode === "demo"
    ? Array.from(new Set(DEMO_JOBS.map((j) => j.location)))
    : Array.from(new Set((realJobs ?? []).map((j) => j.location).filter(Boolean)));

  return (
    <main className="page">
      <h1 className="page-h1">找工作</h1>
      <p className="page-sub">
        {demo.mode === "demo"
          ? "帮你找岗位、准备简历和填写申请，每次提交由你确认。"
          : "正在浏览本机真实岗位库。"}
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, margin: "16px 0 14px" }}>
        <form role="search" onSubmit={(e) => { e.preventDefault(); setQuery(search.trim()); }} style={{ display: "flex", gap: 8 }}>
          <div style={{ position: "relative", flex: 1 }}>
            <Search20Regular aria-hidden style={{ position: "absolute", left: 14, top: 14, color: "var(--text-3)" }} />
            <input
              className="input" style={{ paddingLeft: 44 }}
              placeholder="搜职位、公司或关键词"
              aria-label="搜职位、公司或关键词"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") setQuery(search.trim()); }}
            />
          </div>
          {query && <button type="button" className="btn btn-secondary" onClick={() => { setSearch(""); setQuery(""); }}>清除</button>}
        </form>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" style={{ width: "auto", minWidth: 120 }} aria-label="城市" value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">全部城市</option>
            {cities.map((c) => <option key={c}>{c}</option>)}
          </select>
          <select className="select" style={{ width: "auto", minWidth: 120 }} aria-label="岗位类型" value={empType} onChange={(e) => setEmpType(e.target.value)}>
            {EMPLOYMENT_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
          <button className="btn btn-secondary" onClick={() => setMoreOpen(true)}>更多筛选</button>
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

      {demo.mode === "real" && !realLoading && realJobs !== null && (
        realJobs.length === 0 ? (
          <div className="card"><EmptyState icon="🔎" title="没有匹配的岗位"
            actions={<button className="btn btn-secondary" onClick={() => { setQuery(""); setCity(""); }}>清除筛选</button>}>
            换个关键词，或先清除筛选条件。</EmptyState></div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {realJobs.map((job) => (
              <Card key={job.job_id} onClick={() => router.push(`/jobs/${job.job_id}?mode=real`)}
                ariaLabel={`查看 ${job.company} ${job.title}`}>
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
          <div className="card"><EmptyState icon="🔎" title="没有匹配的岗位"
            actions={<button className="btn btn-secondary" onClick={() => { setQuery(""); setCity(""); setEmpType("全部"); setMoreSalary(false); setMoreDays(false); }}>清除筛选</button>}>
            换个关键词，或先清除筛选条件。</EmptyState></div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {demoJobs.map((job) => <JobCard key={job.id} job={job} />)}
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
