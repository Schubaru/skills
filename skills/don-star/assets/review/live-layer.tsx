/*
  COMMENT MODE ON A LIVE PAGE (the reviewer, 2026-10-10). The review control's Comments row turns it
  on (live-mode.ts); App.tsx mounts this layer on the app's own pages while it is on. It
  REVERSES an earlier rule's "comments live on the board only", for these two trees.

  · A click anywhere drops a pin there and opens a composer. The comment is stored once, as a
    live-page thread (live-pages.ts), and every board frame of this page shows it.
  · The pins already on this page show too: this page's own, and those made on any canvas
    frame of it, with replies and Resolve in place. A canvas pin made on another device's
    layout is placed by the element under it (pin-target.ts); one this layout lacks is
    counted in the banner, not guessed at.
  · It wears the canvas's own comment design: comments-ui.tsx's CommentsOverlay (initial pins,
    the composer, the thread popover) in window coordinates, inside an .rv-root (the reviewer, 2026-10-10).
  · The sign-in is the board's: no session, and the board's email-code login opens as a sheet
    over the page; signed in, nothing asks.
*/
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useWindowLocation as useLocation } from "./window-location";
import { MessageCircle } from "lucide-react";
import { AuthGate, useAuthOptional } from "@/auth/AuthProvider";
import { getSupabase, isRemoteConfigured } from "@/auth/client";
import { CommentsOverlay } from "./comments-ui";
import { deleteRemoteThread, fetchRemoteThreads, upsertRemoteThread } from "./db";
import "./review.css";
import { isDocNote, uid, type CommentAnchor, type CommentThread, type PinTarget } from "./model";
import { findTarget, frameToPage, pageToFrame, targetAt, withoutHref } from "./pin-target";
import { PROJECTS } from "./projects";
import { LIVE_SLUG, pageKey, pageScreenId, screensByPageKey, useLiveComments } from "./live-pages";
import { setLiveCommentMode, useLiveCommentMode } from "./live-mode";
import { usePeople, useReviewerName, type ReviewerIdentity } from "./store";

/** The sign-in, as a sheet over the page until there is a named session. */
export default function LiveCommentsLayer() {
  const remote = isRemoteConfigured();
  const [ready, setReady] = useState<boolean | null>(remote ? null : true);
  useEffect(() => {
    const sb = getSupabase();
    if (!sb) return;
    const named = (s: { user: { user_metadata?: Record<string, unknown> } } | null) =>
      !!s && typeof s.user.user_metadata?.display_name === "string" && !!(s.user.user_metadata.display_name as string).trim();
    void sb.auth.getSession().then(({ data }) => setReady(named(data.session)));
    const { data: sub } = sb.auth.onAuthStateChange((_e, next) => setReady(named(next)));
    return () => sub.subscription.unsubscribe();
  }, []);
  if (ready === null) return null;
  return (
    <div className={ready ? "rv-live-ready" : "rv-root rv-live-gate"}>
      {!ready && (
        <button
          type="button"
          onClick={() => setLiveCommentMode(false)}
          className="rv-live-cancel"
        >
          Cancel
        </button>
      )}
      <AuthGate>
        <Layer />
      </AuthGate>
    </div>
  );
}

/** A pin on this page: a live-page thread, or a canvas thread of a frame of this page. */
type Pinned = { thread: CommentThread; slug: string; project?: string; at: { x: number; y: number } | null };

function Layer() {
  const auth = useAuthOptional();
  const [localName, setLocalName] = useReviewerName(LIVE_SLUG);
  const identity = useMemo<ReviewerIdentity>(
    () => ({ name: auth ? auth.displayName : localName, email: auth?.email, id: auth?.userId }),
    [auth, localName],
  );
  const live = useLiveComments(identity);
  const { pathname, search } = useLocation();
  const key = pageKey(pathname + search);
  const board = useBoardThreads(key);
  const { focus } = useLiveCommentMode();

  /* Re-place pins as the page lays out (fonts, images, a resize). */
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const bump = () => setEpoch((n) => n + 1);
    window.addEventListener("resize", bump);
    const id = window.setInterval(bump, 1500);
    return () => {
      window.removeEventListener("resize", bump);
      window.clearInterval(id);
    };
  }, []);

  const pins: Pinned[] = useMemo(() => {
    void epoch;
    const mine = live.threads
      .filter((t) => t.anchor.type === "screen" && t.anchor.screenId === pageScreenId(key) && !t.resolved)
      .map((t) => ({ thread: t, slug: LIVE_SLUG, at: placeOf(t) }));
    const theirs = board.threads.filter((b) => !b.thread.resolved).map((b) => ({ ...b, at: placeOf(b.thread) }));
    return [...mine, ...theirs].sort((a, b) => a.thread.at - b.thread.at);
  }, [live.threads, board.threads, key, epoch]);

  const [draft, setDraft] = useState<{ x: number; y: number; target?: PinTarget } | null>(null);
  const [open, setOpen] = useState<string | null>(focus);
  const catcher = useRef<HTMLDivElement>(null);
  const people = usePeople(identity);

  /* The canvas overlay draws in window coordinates: follow the scroll and the window. */
  const [view, setView] = useState(() => ({ x: window.scrollX, y: window.scrollY, w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const on = () => setView({ x: window.scrollX, y: window.scrollY, w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || draft || open) return;
      setLiveCommentMode(false);
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [draft, open]);

  /* A link that named a thread scrolls to it once it is placed. */
  const scrolled = useRef(false);
  useEffect(() => {
    if (!focus || scrolled.current) return;
    const p = pins.find((x) => x.thread.id === focus);
    if (p?.at) {
      scrolled.current = true;
      window.scrollTo({ top: Math.max(0, p.at.y - window.innerHeight / 3), behavior: "smooth" });
    }
  }, [focus, pins]);

  const drop = (e: React.MouseEvent) => {
    /* As on the canvas: a click away from an open comment closes it, the next one pins. */
    if (draft || open) {
      setDraft(null);
      setOpen(null);
      return;
    }
    const x = e.clientX + window.scrollX;
    const y = e.clientY + window.scrollY;
    const el = catcher.current;
    if (el) el.style.pointerEvents = "none";
    /* The element under the pin lets every other layout find it; when the exact spot names
       nothing (a bare box), the nearest thing a little around it does. */
    let target = targetAt(window, x, y, false);
    for (const [ox, oy] of [[0, -12], [0, 12], [-20, 0], [20, 0], [0, -28], [0, 28], [-40, 0], [40, 0]]) {
      if (target) break;
      const near = targetAt(window, x + ox, y + oy, false);
      if (near) target = { ...near, fx: Math.min(1, Math.max(0, near.fx)), fy: Math.min(1, Math.max(0, near.fy)) };
    }
    /* A link's href carries the viewer's own params (a bag, a flag), which a board frame's
       copy of the page won't share: its words find it instead. */
    if (target) target = withoutHref(window, target);
    if (el) el.style.pointerEvents = "auto";
    setDraft({ x, y, target });
  };

  const pending = useMemo(() => {
    if (!draft) return null;
    const { dx, dy } = pageToFrame(draft.x, draft.y, 1);
    const anchor: CommentAnchor = { type: "screen", screenId: pageScreenId(key), dx, dy, fw: document.documentElement.clientWidth, target: draft.target };
    return { anchor };
  }, [draft, key]);

  const placed = pins.filter((p) => p.at);
  const unplaced = pins.length - placed.length;
  const byId = useMemo(() => new Map(placed.map((p) => [p.thread.id, p])), [placed]);
  const at = useMemo(() => new Map(placed.map((p) => [p.thread.anchor, p.at!])), [placed]);
  const ids = useMemo(() => new Set(placed.map((p) => p.thread.id)), [placed]);
  const isLive = (id: string) => byId.get(id)?.slug !== undefined && byId.get(id)!.slug === LIVE_SLUG;

  return createPortal(
    <div data-live-comments className="rv-root" style={{ position: "fixed", inset: 0, height: "auto", zIndex: 65, background: "transparent", pointerEvents: "none" }}>
      <div ref={catcher} onClick={drop} style={{ position: "absolute", inset: 0, pointerEvents: "auto", cursor: "crosshair" }} aria-hidden />
      <div className="rv-live-banner" style={{ pointerEvents: "auto" }}>
        <MessageCircle size={14} aria-hidden />
        <span>
          Click anywhere to comment
          {unplaced > 0 && <span className="rv-live-muted"> · {unplaced} on another layout</span>}
        </span>
        <button type="button" onClick={() => setLiveCommentMode(false)} className="rv-live-done">
          Done
        </button>
      </div>
      <CommentsOverlay
        transform={{ x: -view.x, y: -view.y, scale: 1 }}
        size={{ w: view.w, h: view.h }}
        threads={placed.map((p) => p.thread)}
        showComments
        showResolved={false}
        reviewerName={identity.name}
        people={people}
        myEmail={identity.email}
        unread={ids}
        pending={pending}
        onSetReviewerName={(n) => {
          if (!auth) setLocalName(n);
        }}
        onCancelPending={() => setDraft(null)}
        onCreate={(anchor, body, author, image, mentions) => {
          const id = live.add(anchor, author, body, image, undefined, mentions);
          setDraft(null);
          setOpen(id);
        }}
        selectedId={open}
        onSelect={(id) => {
          setDraft(null);
          setOpen(id);
        }}
        onReply={(id, body, author, image, mentions) => {
          const p = byId.get(id);
          if (!p) return;
          if (isLive(id)) live.reply(id, author, body, image, mentions);
          else board.reply(p, identity, body, image, mentions);
        }}
        onRemoveReply={(id, replyId) => {
          const p = byId.get(id);
          if (!p) return;
          if (isLive(id)) live.removeReply(id, replyId);
          else board.removeReply(p, replyId);
        }}
        onResolve={(id, resolved) => {
          const p = byId.get(id);
          if (!p) return;
          if (isLive(id)) live.setResolved(id, resolved);
          else board.resolve(p, resolved);
          if (resolved) setOpen(null);
        }}
        onRemove={(id) => {
          const p = byId.get(id);
          if (!p) return;
          if (isLive(id)) live.remove(id);
          else board.remove(p);
        }}
        onMove={(id, ddx, ddy) => {
          if (isLive(id)) live.move(id, ddx, ddy);
        }}
        onCopyLink={async (id) => {
          await navigator.clipboard?.writeText(`${window.location.origin}${key.split("?")[0]}?${new URLSearchParams({ ...(key.includes("?s=") ? { s: key.split("?s=")[1]! } : {}), comments: id })}`);
        }}
        anchorToWorld={(a) => at.get(a) ?? (pending && a === pending.anchor ? draft! : { x: -999, y: -999 })}
        elsewhereOf={(t) => {
          const p = byId.get(t.id);
          return p?.project ? `From the canvas: ${p.project}` : undefined;
        }}
      />
    </div>,
    document.body,
  );
}

/** Where a pin sits on this page (page CSS px), or null when this layout can't place it. */
function placeOf(t: CommentThread): { x: number; y: number } | null {
  const a = t.anchor;
  if (a.type !== "screen") return null;
  const vw = document.documentElement.clientWidth;
  if (a.fw && Math.abs(a.fw - vw) <= 2) return frameToPage(a.dx, a.dy, a.fw / vw);
  if (a.target) return findTarget(window, a.target);
  /* Made on another width with nothing to look up: only a page made at about this width. */
  if (a.fw && Math.abs(a.fw - vw) / vw < 0.15) return frameToPage(a.dx, a.dy, a.fw / vw);
  return null;
}

/**
 * The canvas threads on any frame of this page, across every board: each project's frames
 * of this key, then that project's threads on them. Replies and Resolve write the thread
 * back to its own board. Loaded once per page key.
 */
function useBoardThreads(key: string) {
  const [threads, setThreads] = useState<{ thread: CommentThread; slug: string; project: string }[]>([]);
  useEffect(() => {
    let on = true;
    void (async () => {
      const found: { thread: CommentThread; slug: string; project: string }[] = [];
      for (const entry of PROJECTS) {
        if (!entry.load || entry.archived) continue;
        try {
          const project = await entry.load();
          const ids = new Set(screensByPageKey(project).get(key) ?? []);
          if (!ids.size) continue;
          const all = isRemoteConfigured() ? await fetchRemoteThreads(entry.slug) : readLocal(entry.slug);
          for (const t of all ?? [])
            if (t.anchor.type === "screen" && ids.has(t.anchor.screenId) && !t.anchor.seen && !isDocNote(t))
              found.push({ thread: t, slug: entry.slug, project: entry.name });
        } catch {
          /* A board that fails to load just shows nothing here. */
        }
      }
      if (on) setThreads(found);
    })();
    return () => {
      on = false;
    };
  }, [key]);

  const write = useCallback((slug: string, next: CommentThread) => {
    setThreads((prev) => prev.map((x) => (x.slug === slug && x.thread.id === next.id ? { ...x, thread: next } : x)));
    if (isRemoteConfigured()) void upsertRemoteThread(slug, next);
    else writeLocal(slug, next);
  }, []);

  return {
    threads,
    reply: (p: Pinned, who: ReviewerIdentity, body: string, image?: string, mentions?: string[]) =>
      write(p.slug, {
        ...p.thread,
        resolved: false,
        replies: [...p.thread.replies, { id: uid(), author: who.name, body, at: Date.now(), email: who.email, image, mentions }],
      }),
    removeReply: (p: Pinned, replyId: string) => write(p.slug, { ...p.thread, replies: p.thread.replies.filter((r) => r.id !== replyId) }),
    resolve: (p: Pinned, resolved: boolean) => write(p.slug, { ...p.thread, resolved }),
    remove: (p: Pinned) => {
      setThreads((prev) => prev.filter((x) => !(x.slug === p.slug && x.thread.id === p.thread.id)));
      if (isRemoteConfigured()) void deleteRemoteThread(p.thread.id);
      else writeLocal(p.slug, null, p.thread.id);
    },
  };
}

function readLocal(slug: string): CommentThread[] {
  try {
    return JSON.parse(window.localStorage.getItem(`rv:${slug}:comments`) ?? "[]") as CommentThread[];
  } catch {
    return [];
  }
}

function writeLocal(slug: string, next: CommentThread | null, removeId?: string): void {
  try {
    const all = next ? readLocal(slug).map((t) => (t.id === next.id ? next : t)) : readLocal(slug).filter((t) => t.id !== removeId);
    window.localStorage.setItem(`rv:${slug}:comments`, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}
