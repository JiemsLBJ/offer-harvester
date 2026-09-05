"use client";

// vinext(beta) 的 useSearchParams 在带查询串的首屏会挂起 Suspense，
// 这里改用 history API 的外部存储订阅：导航（push/replace/popstate）都会触发。
import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

let patched = false;
function patchHistory() {
  if (patched || typeof window === "undefined") return;
  patched = true;
  for (const name of ["pushState", "replaceState"] as const) {
    const original = window.history[name].bind(window.history);
    window.history[name] = (...args: Parameters<History["pushState"]>) => {
      const result = original(...args);
      notify();
      return result;
    };
  }
}

function subscribe(callback: () => void) {
  patchHistory();
  listeners.add(callback);
  window.addEventListener("popstate", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("popstate", callback);
  };
}

export function useLocationSearch(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => "",
  );
}

export function useQueryParams(): URLSearchParams {
  return new URLSearchParams(useLocationSearch());
}
