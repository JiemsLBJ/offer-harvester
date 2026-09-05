"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowLeft20Regular } from "@fluentui/react-icons";
import { api } from "@/app/lib/api";
import { JobActions, JobDetailBody, type DetailJob } from "@/app/components/job-detail";
import type { PublicJob } from "@/app/lib/types";

export default function JobDetailPage() {
  const params = useParams<{ jobId: string }>();
  const jobId = params?.jobId || "";
  const [job, setJob] = useState<DetailJob | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    api
      .job(jobId)
      .then(async (payload: PublicJob) => {
        if (!active) return;
        try {
          const priv = await api.privateJob(jobId);
          setJob({ ...payload, decision: priv.decision });
        } catch {
          setJob(payload); // 公开模式下无私人叠加
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "岗位不存在或无法连接本机服务");
      });
    return () => {
      active = false;
    };
  }, [jobId]);

  return (
    <main className="page-wrap" style={{ maxWidth: 980 }}>
      <Link href="/jobs" className="nav-link" style={{ display: "inline-flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
        <ArrowLeft20Regular /> 返回岗位列表
      </Link>
      {error && (
        <div className="error-banner" role="alert">
          <strong>无法打开岗位：</strong><span>{error}</span>
        </div>
      )}
      {!job && !error && <div className="skeleton">{[1, 2, 3].map((i) => <span key={i} />)}</div>}
      {job && (
        <div className="panel">
          <JobDetailBody job={job} />
          <JobActions job={job} isPrivate={"decision" in job} />
        </div>
      )}
    </main>
  );
}
