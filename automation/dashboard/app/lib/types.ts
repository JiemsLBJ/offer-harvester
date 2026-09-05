// 共享类型（R7/R10）：岗位（公开白名单）、私人叠加、申请记录、来源运行。
export interface JobSourceRef {
  provider: string;
  url: string;
  source_state?: string;
  last_seen_at?: string;
  last_detail_at?: string;
  last_fetch_status?: string;
}

export interface PublicJob {
  job_id: string;
  company: string;
  title: string;
  location: string;
  work_mode: string;
  category: string;
  salary_raw: string;
  days_per_week: number | null;
  months: number | null;
  posted_date: string;
  deadline_raw: string;
  deadline_date: string;
  first_seen_at: string;
  last_detail_at: string;
  jd_text: string;
  state: string;
  sources: JobSourceRef[];
}

export interface JobDecision {
  favorite: number;
  disliked: number;
  queue_status: string;
  queue_reason: string;
  resume_path: string;
  resume_filename: string;
  fit_hint: string;
}

export interface JobRanking {
  rank_score: number | null;
  rank_verdict: string;
  rank_status: string;
  location_verdict?: string;
  language_gate?: string;
}

export interface PrivateJob extends PublicJob {
  decision: JobDecision | null;
  ranking: JobRanking | null;
  submission_portals: string[];
}

export interface JobListResponse {
  total: number;
  page: number;
  per_page: number;
  items: PublicJob[];
  facets: Record<string, Array<{ value: string; count: number }>>;
}

export interface PrivateJobListResponse extends Omit<JobListResponse, "items"> {
  items: PrivateJob[];
}

export interface Application {
  id: string;
  portal: string;
  company: string;
  title: string;
  url: string;
  status: string;
  sector: string;
  role_type: string;
  location: string;
  work_mode: string;
  fit_rating: string;
  deadline: string;
  contact_person: string;
  next_action: string;
  next_action_date: string;
  notes: string;
  tags: string[];
  resume: string;
  receipt: string;
  error: string;
  steps: string[];
  job_id?: string;
  applied_at?: string;
  created_at: string;
  updated_at: string;
  events?: Array<{ from_status: string; to_status: string; note: string; created_at: string }>;
}

export interface Requirement {
  id: string;
  portal: string;
  field_key: string;
  label: string;
  data_type: string;
  required: boolean;
  sensitive: boolean;
  profile_path: string;
  resolution_status: string;
  occurrences: number;
  last_seen: string;
  last_issue: string;
  sample_context: Array<{ company?: string; title?: string; url?: string }>;
}

export interface SourceRun {
  id: string;
  portal: string;
  status: string;
  mode: string;
  keyword: string;
  location: string;
  discovered_count: number;
  new_count: number;
  entry_url: string;
  message: string;
  finished_at: string;
  details?: {
    batch_id?: string;
    list_requests?: number;
    detail_requests?: number;
    detail_cache_hits?: number;
    added?: number;
    updated?: number;
    unchanged?: number;
    suspected_duplicates?: number;
    failures?: number;
    truncated?: boolean;
    partial?: boolean;
    jobs?: Array<{ job_id?: string; title: string; company: string; url: string; is_new?: boolean; already_tracked?: boolean }>;
    errors?: string[];
  };
}

export interface JobSource {
  portal: string;
  name: string;
  category: string;
  tier: string;
  enabled: boolean;
  mode: string;
  entry_url: string;
  cadence: string;
  description: string;
  seen_count: number;
  health: string;
  message: string;
  last_run?: SourceRun | null;
}

export interface DashboardPayload {
  applications: Application[];
  requirements: Requirement[];
  sources: JobSource[];
  source_runs: SourceRun[];
  scrape_activity: Array<{ date: string; discovered_count: number; new_count: number; runs: number }>;
  source_summary: {
    primary: number; enabled: number; healthy: number; warnings: number;
    tracked_jobs: number; batches: number;
  };
  summary: {
    total: number; active: number; applied: number; interview: number; offer: number;
    missing_fields: number;
    status_counts: Record<string, number>;
    portal_counts: Record<string, number>;
    activity: Array<{ date: string; count: number }>;
  };
}

export interface BrowserSessionInfo {
  session_id: string;
  profile: string;
  port: number;
  pid: number;
  created_at: string;
  last_checked_at?: string;
  tabs: number;
  state: string;
}

export interface BrowserTabInfo {
  session_id: string;
  profile?: string;
  target_id: string;
  title: string;
  url: string;
}

export interface TaskInfo {
  id: string;
  kind: string;
  params: Record<string, unknown>;
  status: "queued" | "running" | "succeeded" | "partial" | "failed" | "interrupted";
  progress?: Array<{ ts: string; message: string }>;
  result?: Record<string, unknown>;
  error?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}
