"use client";

import { useCallback, useEffect, useState } from "react";
import { API_BASE, request } from "./api";
import type { PublicJob } from "./types";

export type Facts = {
  identity: Record<string, string>;
  education: Record<string, unknown>[];
  experience: Record<string, unknown>[];
  projects: Record<string, unknown>[];
  skills: Record<string, unknown>;
  awards: unknown[];
  availability: Record<string, unknown>;
  self_intro: Record<string, string>;
};
export type Profile = { profile: Facts; version: string; preferences: Record<string, string>; exists: boolean; missing: string[] };
export type Assessment = { label: string; summary: string; rows: { requirement: string; verdict: string; evidence: string; note: string }[]; other_requirements: string[] };
export type Material = { id: string; filename: string; created_at: string; sha256: string; adjustments: string[]; validation: { pages: number; omitted: string[]; photo_used: boolean } };
export type Capability = { fill_supported: boolean; url: string; label: string; validation: string };
export type ConsumerApplication = {
  id: string; job_id?: string; company: string; title: string; url: string; stage: string; label: string; receipt: string;
  next_action: string; next_action_date: string; notes: string; updated_at: string;
  job: PublicJob | null; material: Material | null; assessment: Assessment | null; stale: boolean;
  preparation: { scope?: string; stage?: string; message?: string; issues?: string[]; task_id?: string; events?: { stage: string; message: string; at: string }[] };
  review: { id: string; valid: boolean; expires_at: number; issues: string[]; fields: string[]; screenshot_url: string } | null;
  attempt: { outcome: string; note?: string; receipt?: string } | null; capability: Capability | null;
};
export type PrepareContext = { job: PublicJob; profile: Profile; job_version: string; capability: Capability; assessment: Assessment | null; problem: string; application: ConsumerApplication | null };
export const consumer = {
  get: <T,>(path: string) => request<T>(`/api/consumer/${path}`),
  post: <T,>(path: string, payload: object = {}) => request<T>(`/api/consumer/${path}`, { method: "POST", body: JSON.stringify(payload) }),
  file: (id: string, preview = false) => `${API_BASE}/api/consumer/materials/${id}/${preview ? "preview" : "file"}`,
};
export function useConsumer<T>(path: string, poll = false) {
  const [state, setState] = useState<{ path: string; data?: T; error: string }>({ path, error: "" });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const data = await consumer.get<T>(path);
        if (active) setState({ path, data, error: "" });
      } catch (e) {
        if (active) setState(s => ({ path, data: s.path === path ? s.data : undefined, error: e instanceof Error ? e.message : "本机服务暂时不可用" }));
      } finally { if (active && poll) timer = setTimeout(read, 1500); }
    }
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [path, poll, version]);
  return { data: state.path === path ? state.data : undefined, error: state.path === path ? state.error : "", reload };
}
export const ACTIVE_STAGES = new Set(["queued", "assessing", "generating", "filling", "login_required", "checking", "submitting"]);
export const DONE_STAGES = new Set(["submitted", "applied", "user_confirmed", "interview", "offer", "hired", "rejected", "withdrawn", "no_response", "offer_declined"]);
export function readable(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(readable).filter(Boolean).join("、");
  if (typeof value === "object") return Object.values(value).map(readable).filter(Boolean).join(" · ");
  return String(value);
}
