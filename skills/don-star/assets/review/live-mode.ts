// Comment mode on a live page (live-layer.tsx): on, and the thread to open, if a link named
// one. A tiny module of its own so the review controls can switch it without loading the
// layer. `?comments=1` turns it on from a link; `?comments=<thread id>` also opens that thread.

import { useSyncExternalStore } from "react";

type Mode = { on: boolean; focus: string | null };

let mode: Mode = (() => {
  if (typeof window === "undefined") return { on: false, focus: null };
  const v = new URLSearchParams(window.location.search).get("comments");
  return v ? { on: true, focus: v === "1" ? null : v } : { on: false, focus: null };
})();
const subs = new Set<() => void>();

export function setLiveCommentMode(on: boolean): void {
  mode = { on, focus: on ? mode.focus : null };
  subs.forEach((f) => f());
}

export function useLiveCommentMode(): Mode {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => mode,
    () => mode,
  );
}
