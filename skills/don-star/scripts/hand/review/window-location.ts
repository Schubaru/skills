// The page's location for a review layer mounted in its OWN React root (review-tools.ts), which
// sits outside the app's router and so can't call useLocation(). History is patched once to
// announce pushState / replaceState; back and forward arrive as popstate.
import { useSyncExternalStore } from "react";

const EVENT = "rv:locationchange";
let patched = false;

function patch() {
  if (patched || typeof window === "undefined") return;
  patched = true;
  for (const k of ["pushState", "replaceState"] as const) {
    const orig = history[k].bind(history);
    history[k] = (...args: Parameters<History["pushState"]>) => {
      orig(...args);
      window.dispatchEvent(new Event(EVENT));
    };
  }
}

function subscribe(f: () => void): () => void {
  patch();
  window.addEventListener(EVENT, f);
  window.addEventListener("popstate", f);
  return () => {
    window.removeEventListener(EVENT, f);
    window.removeEventListener("popstate", f);
  };
}

let last = { pathname: "", search: "", key: "" };
function snapshot() {
  const key = window.location.pathname + window.location.search;
  if (key !== last.key) last = { pathname: window.location.pathname, search: window.location.search, key };
  return last;
}

/** `{ pathname, search }`, re-rendering on every navigation. */
export function useWindowLocation(): { pathname: string; search: string } {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
