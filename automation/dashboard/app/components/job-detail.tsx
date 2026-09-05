"use client";

import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
} from "@fluentui/react-components";
import {
  ArrowExportLtr20Regular,
  Bookmark20Filled,
  Bookmark20Regular,
  Dismiss20Regular,
  PlayCircle20Regular,
} from "@fluentui/react-icons";
import { api, ApiError } from "@/app/lib/api";
import {
  daysUntil,
  portalLabel,
  queueLabel,
  shortDate,
  SOURCE_STATE_LABELS,
} from "@/app/lib/format";
import type { JobDecision, PublicJob } from "@/app/lib/types";

export type DetailJob = PublicJob & { decision?: JobDecision | null };

export function StateBadge({ state }: { state: string }) {
  const label = { open: "在招", expired: "已过期", closed: "已关闭" }[state] || state;
  return <span className={`badge badge-${state || "neutral"}`}>{label}</span>;
}

export function JobFacts({ job }: { job: PublicJob }) {
  const facts: Array<[string, string]> = [
    ["地点", job.location || ""],
    ["薪资原文", job.salary_raw || ""],
    ["每周天数", job.days_per_week ? `${job.days_per_week} 天` : ""],
    ["实习时长", job.months ? `${job.months} 个月` : ""],
    ["发布日期", job.posted_date || ""],
    ["截止", job.deadline_date || job.deadline_raw || ""],
    ["工作模式", job.work_mode || ""],
    ["类别", job.category || ""],
  ];
  return (
    <dl className="fact-grid">
      {facts.map(([label, value]) => (
        <div className="fact" key={label}>
          <dt>{label}</dt>
          <dd>{value || <span className="jd-missing">未提供</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export function JobActions({ job, isPrivate, onChanged }: {
  job: DetailJob;
  isPrivate: boolean;
  onChanged?: () => void;
}) {
  const [decision, setDecision] = useState(job.decision);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [queueDialog, setQueueDialog] = useState(false);
  const [resumePath, setResumePath] = useState(job.decision?.resume_path || "");
  const [resumeFilename, setResumeFilename] = useState(job.decision?.resume_filename || "");

  useEffect(() => setDecision(job.decision), [job.decision]);

  if (!isPrivate) {
    return (
      <div className="action-row">
        <span className="source-tag">公开只读模式：登录本机私人服务后可收藏与入队</span>
      </div>
    );
  }

  const call = async (fn: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setMessage("");
    try {
      await fn();
      const fresh = await api.privateJob(job.job_id);
      setDecision(fresh.decision);
      setMessage(note);
      onChanged?.();
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const queueStatus = decision?.queue_status || "";
  const fav = Boolean(decision?.favorite);

  return (
    <div className="action-row">
      <Button
        size="small"
        icon={fav ? <Bookmark20Filled style={{ color: "var(--star)" }} /> : <Bookmark20Regular />}
        disabled={busy}
        onClick={() => call(() => api.setDecision(job.job_id, { favorite: !fav }), fav ? "已取消收藏" : "已收藏")}
      >
        {fav ? "已收藏" : "收藏"}
      </Button>
      <Button
        size="small"
        icon={<Dismiss20Regular />}
        disabled={busy}
        onClick={() => call(() => api.setDecision(job.job_id, { disliked: !decision?.disliked }), "已更新")}
      >
        {decision?.disliked ? "取消不感兴趣" : "不感兴趣"}
      </Button>
      {queueStatus ? (
        <>
          <span className={`badge badge-${queueStatus === "reviewing" || queueStatus === "submitted" ? "reviewing" : "queued"}`}>
            队列：{queueLabel(queueStatus)}
          </span>
          <Button size="small" disabled={busy} onClick={() => call(() => api.queueRemove(job.job_id), "已移出队列")}>
            移出队列
          </Button>
        </>
      ) : (
        <Button size="small" appearance="primary" disabled={busy} onClick={() => setQueueDialog(true)}>
          加入准备队列
        </Button>
      )}
      {queueStatus === "ready" && (
        <Button
          size="small"
          icon={<PlayCircle20Regular />}
          disabled={busy}
          onClick={() => call(() => api.submitTask("fill_job", { job_id: job.job_id }), "填写任务已启动，请在任务进度中查看")}
        >
          启动自动填写
        </Button>
      )}
      {(job.sources || []).map((source) => (
        <a
          key={source.url}
          className="source-tag"
          href={source.url}
          target="_blank"
          rel="noreferrer noopener nofollow"
        >
          {portalLabel(source.provider)} 原帖 <ArrowExportLtr20Regular />
        </a>
      ))}
      {message && <span className="source-tag">{message}</span>}
      {decision?.queue_reason && <span className="source-tag">提示：{decision.queue_reason}</span>}

      <Dialog open={queueDialog} onOpenChange={(_, data) => setQueueDialog(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>加入私人准备队列</DialogTitle>
            <DialogContent>
              <p style={{ fontSize: 13.5, color: "var(--text-muted)" }}>
                绑定岗位定向简历（可选，路径必须位于仓库 <code>cv/</code> 或 <code>documents/</code> 内）。
                未完成评估或未绑定材料时，会先进入对应待办状态并提示原因。
              </p>
              <div style={{ display: "grid", gap: 10 }}>
                <Input
                  placeholder="cv/main_公司_岗位.pdf"
                  value={resumePath}
                  onChange={(_, data) => setResumePath(data.value)}
                  aria-label="定向简历路径"
                />
                <Input
                  placeholder="岗位要求的上传文件名（可选）"
                  value={resumeFilename}
                  onChange={(_, data) => setResumeFilename(data.value)}
                  aria-label="上传文件名"
                />
              </div>
            </DialogContent>
            <DialogActions>
              <Button size="small" onClick={() => setQueueDialog(false)}>取消</Button>
              <Button
                size="small"
                appearance="primary"
                disabled={busy}
                onClick={() =>
                  call(
                    () => api.queueAdd(job.job_id, resumePath.trim(), resumeFilename.trim()),
                    "已加入准备队列",
                  ).then(() => setQueueDialog(false))}
              >
                加入队列
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}

export function JobDetailBody({ job }: { job: DetailJob }) {
  return (
    <article className="job-detail">
      <h1>{job.title || "未提供岗位名"}</h1>
      <p className="job-detail-company">
        {job.company || "未提供公司"} · <StateBadge state={job.state} />
        {job.deadline_date && daysUntil(job.deadline_date) !== null && daysUntil(job.deadline_date)! <= 7 && daysUntil(job.deadline_date)! >= 0 && (
          <span className="badge badge-expired" style={{ marginLeft: 6 }}>
            {daysUntil(job.deadline_date)} 天后截止
          </span>
        )}
      </p>
      <JobFacts job={job} />
      <section aria-label="职位描述">
        {job.jd_text ? (
          <div className="jd-text">{job.jd_text}</div>
        ) : (
          <p className="jd-missing">
            暂无 JD 内容（该来源列表未提供详情文本）。最后成功获取详情：
            {job.last_detail_at ? shortDate(job.last_detail_at) : "从未"}；可在来源刷新后重试。
          </p>
        )}
      </section>
      <p style={{ color: "var(--text-faint)", fontSize: 12, marginTop: 16 }}>
        首次发现 {shortDate(job.first_seen_at)} · 来源{" "}
        {(job.sources || []).map((s) => `${portalLabel(s.provider)}（${s.source_state ? SOURCE_STATE_LABELS[s.source_state] || s.source_state : "待核实"}）`).join("、") || "未知"}
      </p>
    </article>
  );
}
