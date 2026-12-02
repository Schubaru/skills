// COMMENTS ON THE LIVE PAGES (the reviewer, 2026-10-10: "allow comments on actual pages (e.g. /web)
// from the settings button… it's ok if the comment appears anywhere that page appears in a
// canvas"). A comment made on a page in its own tab is stored ONCE, under its own slug, and
// the board shows it on every frame of that page.
//
// ⚠ IT IS AN ORDINARY SCREEN-ANCHORED THREAD whose screen is the page itself:
// `screenId: "@page:<key>"`, `dx`/`dy` in frame units at `fw` = the viewport width it was made
// at (pin-target.ts `pageToFrame`, k = 1), and the element under it in `target`. So the
// store's move, replant and look-up (`locate`, `anchor.at`) work on it unchanged, and a board
// draws it on a frame by swapping the screen id for the frame's own (`mergeLive`).
//
// THE KEY is the page's path plus its step (`?s=`), nothing else (the reviewer: "same path + step"):
// /web/weight matches every /web/weight frame; an intake step only frames of that step;
// viewer and scenario params are ignored.
//
// A page no frame shows still keeps its comments: they show on the page, and in the sidebar
// of the board that owns that part of the site, with a note (`orphansFor`).

import { useMemo } from "react";
import { EMPTY_SNAPSHOT, type CommentThread, type ReviewProject } from "./model";
import { useComments, type ReviewerIdentity } from "./store";

/** Where live-page comments are stored: one slug for every page. */
export const LIVE_SLUG = "live-pages";
const PAGE_PREFIX = "@page:";
/** A board frame's copy of a live comment: `<thread id>~<screen id>`. */
const SEP = "~";

/** A page as comments know it: the path and the step, if the url names one. */
export function pageKey(url: string): string {
  const u = new URL(url, "http://x");
  const s = u.searchParams.get("s");
  return s ? `${u.pathname}?s=${s}` : u.pathname;
}

export const pageScreenId = (key: string): string => `${PAGE_PREFIX}${key}`;
export const isPageScreenId = (id: string): boolean => id.startsWith(PAGE_PREFIX);
export const keyOfPageScreenId = (id: string): string => id.slice(PAGE_PREFIX.length);

/** The thread a board frame's copy stands for. */
export const baseThreadId = (id: string): string => (id.includes(SEP) ? id.slice(0, id.indexOf(SEP)) : id);
export const isLiveCopy = (id: string): boolean => id.includes(SEP);

/** Every url-sourced screen of a project, by page key. */
export function screensByPageKey(project: ReviewProject): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const p of project.pages)
    for (const f of p.flows)
      for (const s of f.screens) {
        if (s.source.kind !== "url") continue;
        const k = pageKey(s.source.src);
        m.set(k, [...(m.get(k) ?? []), s.id]);
      }
  return m;
}

/** The board that owns a page nobody has framed: the app's own pages are the redesign's;
 *  anything else belongs to every board that frames a page under the same first segment. */
export function ownsPath(_slug: string, project: ReviewProject, path: string): boolean {
  const first = path.split("/")[1] ?? "";
  for (const p of project.pages)
    for (const f of p.flows)
      for (const s of f.screens)
        if (s.source.kind === "url" && new URL(s.source.src, "http://x").pathname.split("/")[1] === first) return true;
  return false;
}

/** The live-page comments store. */
export function useLiveComments(identity: ReviewerIdentity) {
  return useComments(LIVE_SLUG, EMPTY_SNAPSHOT, identity);
}

type Store = ReturnType<typeof useComments>;

/**
 * The board's comments: its own, plus a copy of every live-page comment on each frame of
 * that page. Every action on a copy goes to the live thread (its id is the copy's base),
 * so a reply on one frame shows on all of them and on the page. `orphans` are the live
 * comments on a page this board owns but frames nowhere.
 */
export function useMergedComments(own: Store, live: Store, project: ReviewProject, slug: string) {
  const index = useMemo(() => screensByPageKey(project), [project]);
  const { copies, orphans } = useMemo(() => {
    const copies: CommentThread[] = [];
    const orphans: CommentThread[] = [];
    for (const t of live.threads) {
      if (t.anchor.type !== "screen" || !isPageScreenId(t.anchor.screenId)) continue;
      const key = keyOfPageScreenId(t.anchor.screenId);
      const screens = index.get(key);
      if (screens?.length) for (const sid of screens) copies.push({ ...t, id: `${t.id}${SEP}${sid}`, anchor: { ...t.anchor, screenId: sid } });
      else if (ownsPath(slug, project, key.split("?")[0]!)) orphans.push(t);
    }
    return { copies, orphans };
  }, [live.threads, index, project, slug]);

  return useMemo(() => {
    const pick = (id: string) => (isLiveCopy(id) || live.threads.some((t) => t.id === id) ? live : own);
    return {
      ...own,
      /** The board's own threads alone: what the committed snapshot holds. */
      ownThreads: own.threads,
      threads: copies.length ? [...own.threads, ...copies] : own.threads,
      orphans,
      reply: (id: string, author: string, body: string, image?: string, mentions?: string[]) => pick(id).reply(baseThreadId(id), author, body, image, mentions),
      removeReply: (id: string, replyId: string) => pick(id).removeReply(baseThreadId(id), replyId),
      setResolved: (id: string, resolved: boolean) => pick(id).setResolved(baseThreadId(id), resolved),
      remove: (id: string) => pick(id).remove(baseThreadId(id)),
      move: (id: string, ddx: number, ddy: number) => pick(id).move(baseThreadId(id), ddx, ddy),
      moveSeen: (id: string, ddx: number, ddy: number) => pick(id).moveSeen(baseThreadId(id), ddx, ddy),
      replant: (id: string, dx: number, dy: number, fw: number) => pick(id).replant(baseThreadId(id), dx, dy, fw),
      locate: (...[id, at, found]: Parameters<Store["locate"]>) => pick(id).locate(baseThreadId(id), at, found),
    };
  }, [own, live, copies, orphans]);
}
