// Slideshow modality: the selected screen rendered at reading size. The screen
// feed that used to live here is now the shared board sidebar (sidebar.tsx),
// rendered by app.tsx in both modalities. Arrow keys step through the whole
// flow, so a full pass never touches the mouse.

import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { CaretLeft, CaretRight } from "./icons";
import { clamp, type FlowLayout, type Point, type Size } from "./layout";
import {
  type CommentAnchor,
  type CommentThread,
  type DocKind,
  type Person,
  type ReviewEntry,
  type ReviewStatus,
  type PinTarget,
  type SeenAt,
} from "./model";
import { isOffScreen, madeAtOtherSize, madeInView, pinIsHere, readPlace, seenLabel, VIEW_LABEL, type Place } from "./where";
import { parkedAt, spotFor, targetAt } from "./pin-target";
import { CommentsOverlay } from "./comments-ui";
import { ScreenEvents } from "./events-ui";
import { ScreenFrame, ScreenReviewBar, type FrameScrollApi } from "./frame";
import { NONE, type OffSet } from "../review-flags";
import { screenOffFlag } from "./flags-ui";

/** Slides zoom is relative to the fitted screen: 1 = fit. Same gesture set as
 *  the canvas (toolbar buttons, pinch, ctrl/⌘ scroll), clamped here. */
export const SLIDE_ZOOM_MIN = 0.25;
export const SLIDE_ZOOM_MAX = 4;

export type SlideCommentsProps = {
  commentMode: boolean;
  commentCursor: string;
  threads: CommentThread[];
  showComments: boolean;
  showResolved: boolean;
  reviewerName: string;
  people: Person[];
  myEmail?: string;
  unread: Set<string>;
  onSetReviewerName: (n: string) => void;
  pending: { anchor: CommentAnchor } | null;
  onDropPin: (dx: number, dy: number) => void;
  onCancelPending: () => void;
  onCreate: (anchor: CommentAnchor, body: string, author: string, image?: string, mentions?: string[]) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onReply: (id: string, body: string, author: string, image?: string, mentions?: string[]) => void;
  onRemoveReply: (id: string, replyId: string) => void;
  onResolve: (id: string, resolved: boolean) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, ddx: number, ddy: number) => void;
  /** Move a pin that records where it was made: deltas in the page's CSS px. */
  onMoveSeen: (id: string, ddx: number, ddy: number) => void;
  /** Put a pin down again at this frame's size (see madeAtOtherSize). */
  onReplant: (id: string, dx: number, dy: number, fw: number) => void;
  onCopyLink: (id: string) => void | Promise<void>;
  seenHref?: (t: CommentThread) => string | undefined;
  /** For a pin made at another device size: that view, and the switch to it. */
  madeInOf?: (t: CommentThread, frameW: number | undefined) => { label: string; onSwitch: () => void } | undefined;
};

/** Reads the stage's live page for a pin about to drop at stage point (dx, dy):
 *  `seen` when it has walked off the selected screen (the place to record,
 *  model.ts SeenAt), otherwise `target`, the element the reviewer clicked
 *  (pin-target.ts), so the pin can follow it to the other device's layout. */
export type StageSeen = (dx: number, dy: number) => { seen?: SeenAt; target?: PinTarget };

export function SlidesView({
  flows,
  liveViewport,
  selectedScreenId,
  index,
  total,
  onStep,
  zoom,
  onZoomBy,
  screenStatus,
  screenEntry,
  setScreen,
  comments,
  frameKey,
  onFrameNavigate,
  captureApi,
  events,
  seenApi,
  off = NONE,
}: {
  /** Feature flags that are off (src/flags.ts); see ScreenFrame's `off`/`offFlag`. */
  off?: OffSet;
  flows: FlowLayout[];
  /** Layout viewport for live url frames (device switcher in the toolbar). */
  liveViewport: { w: number; h: number };
  selectedScreenId: string | null;
  index: number;
  total: number;
  onStep: (delta: number) => void;
  /** User zoom relative to the fitted screen (1 = fit); owned by the toolbar. */
  zoom: number;
  onZoomBy: (factor: number) => void;
  screenStatus: (screenId: string) => ReviewStatus | undefined;
  /** Full triage entry, for who-set-this tooltips. */
  screenEntry: (screenId: string) => ReviewEntry | undefined;
  setScreen: (screenId: string, next: ReviewEntry) => void;
  comments: SlideCommentsProps;
  /** Remount ticket for the stage frame. User-initiated selections bump it (a
   *  fresh boot at the new screen's seeded URL); board-follows from in-frame
   *  navigation keep it, so the app the reviewer is mid-walk in never reloads
   *  under them (the frame pins its src — see LiveScreen). */
  frameKey: number;
  /** In-frame SPA navigations from the stage, so the board can follow. */
  onFrameNavigate: (url: string) => void;
  /** Handle on the stage's booted iframe. Downloading the screen shoots THIS
   *  frame, so an export matches the state the reviewer walked into rather
   *  than a fresh boot of the seeded URL. */
  captureApi?: MutableRefObject<HTMLIFrameElement | null>;
  /** Documentation events for the selected screen (events-ui.tsx) — same list
   *  the canvas shows below the frame; null hides the row (events toggled off). */
  events: {
    forScreen: (screenId: string) => CommentThread[];
    onAdd: (screenId: string, kind: DocKind, body: string, author: string) => void;
    onRemove: (id: string) => void;
    reviewerName: string;
    onSetReviewerName: (n: string) => void;
  } | null;
  /** Filled by the stage: where a pin dropped now would really be (see StageSeen). */
  seenApi?: MutableRefObject<StageSeen | null>;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Size>({ w: 900, h: 640 });
  const [box, setBox] = useState<Point>({ x: 0, y: 0 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setStage({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The frame simulates the user's viewport: content taller than the frame
  // scrolls inside it. Pins anchor to content coordinates (dy includes
  // scroll), so they stay glued to what they point at.
  const scrollApiRef = useRef<FrameScrollApi | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  // Keyed to the frame instance, not the selection: a board-follow (the frame
  // navigated itself, the selection catches up) keeps the same live iframe, so
  // its scroll bridge stays valid and must not be dropped.
  useEffect(() => {
    scrollApiRef.current = null;
    setScrollTop(0);
  }, [frameKey]);

  // Where the live page really is. The stage frame is the real app, so a
  // reviewer can walk it somewhere the board can't follow (src/review/where.ts).
  // `baseHeading` is the heading at their first touch since this screen was
  // selected; `here` is re-read on every touch, navigation and a slow tick.
  const localFrameRef = useRef<HTMLIFrameElement | null>(null);
  const frameRef = captureApi ?? localFrameRef;
  const baseHeading = useRef<string | null | undefined>(undefined);
  const [here, setHere] = useState<{ place: Place | null; off: boolean }>({ place: null, off: false });
  useEffect(() => {
    baseHeading.current = undefined;
  }, [selectedScreenId, frameKey]);

  const selFlow = flows.find((fl) => fl.screens.some((s) => s.screen.id === selectedScreenId));
  const sel = selFlow?.screens.find((s) => s.screen.id === selectedScreenId);
  const fitScale = sel ? clamp(Math.min((stage.w - 96) / sel.w, (stage.h - 48) / sel.h), 0.2, 1.1) : 1;
  const scale = fitScale * zoom;

  const selSrc = sel?.screen.source.kind === "url" ? sel.screen.source.src : null;
  const readHere = (): { place: Place | null; off: boolean } => {
    const place = readPlace(frameRef.current?.contentWindow);
    return { place, off: !!place && !!selSrc && isOffScreen(place, selSrc, baseHeading.current) };
  };
  const refreshHere = () => {
    const next = readHere();
    setHere((prev) =>
      prev.off === next.off && prev.place?.url === next.place?.url && prev.place?.heading === next.place?.heading
        ? prev
        : next,
    );
  };
  const refreshRef = useRef(refreshHere);
  refreshRef.current = refreshHere;
  useEffect(() => {
    refreshRef.current();
    const tick = window.setInterval(() => refreshRef.current(), 400);
    return () => window.clearInterval(tick);
  }, [selectedScreenId, frameKey]);
  const onFrameInteract = () => {
    if (baseHeading.current === undefined) {
      baseHeading.current = readPlace(frameRef.current?.contentWindow)?.heading ?? null;
    }
    // The press is about to change the page: read again once it has.
    window.setTimeout(() => refreshRef.current(), 250);
  };

  /** The live page inside the screen box: where it starts (screen units), how
   *  many screen units one page CSS px is, and the page's viewport width. */
  const frameGeom = () => {
    const frame = frameRef.current;
    const box = boxRef.current;
    let win: Window | null = null;
    try {
      win = frame?.contentWindow ?? null;
      if (!frame || !box || !win || !win.innerWidth) return null;
    } catch {
      return null;
    }
    const fr = frame.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    return {
      k: fr.width / scale / win.innerWidth,
      offX: (fr.left - br.left) / scale,
      offY: (fr.top - br.top) / scale,
      vw: win.innerWidth,
    };
  };

  if (seenApi) {
    seenApi.current = (dx, dy) => {
      const { place, off } = readHere();
      const g = frameGeom();
      if (!place || !g) return {};
      // Stage point (screen units, scroll included) → the page's own CSS px.
      const { k, offX, offY } = g;
      const win = frameRef.current!.contentWindow!;
      const x = Math.round((dx - offX) / k);
      const y = Math.round((dy - offY) / k);
      if (!off) return { target: targetAt(win, x, y, false) };
      return {
        seen: { url: place.url, ...(place.heading ? { heading: place.heading } : null), x, y, vw: win.innerWidth },
      };
    };
  }

  // Same zoom gestures as the canvas: pinch (Safari's native gesture events)
  // and ctrl/⌘ scroll, funneled into the shared toolbar zoom. A plain wheel
  // stays native — it scrolls the stage when the screen overflows it.
  const outerRef = useRef<HTMLDivElement>(null);
  const gesturingRef = useRef(false);
  const onZoomByRef = useRef(onZoomBy);
  onZoomByRef.current = onZoomBy;
  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || gesturingRef.current) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      onZoomByRef.current(clamp(Math.exp(-e.deltaY * unit * 0.012), 0.4, 2.5));
    };
    let last = 1;
    const onStart = (e: Event) => {
      e.preventDefault();
      gesturingRef.current = true;
      last = 1;
    };
    const onChange = (e: Event) => {
      e.preventDefault();
      const s = (e as unknown as { scale: number }).scale;
      const ratio = s / last;
      last = s;
      if (Number.isFinite(ratio) && ratio > 0) onZoomByRef.current(ratio);
    };
    const onEnd = (e: Event) => {
      e.preventDefault();
      gesturingRef.current = false;
    };
    el.addEventListener("wheel", onWheel, { passive: false });

    /**
     * ⚠ The stage frame is INTERACTIVE, so a wheel with the cursor inside the
     * screen is delivered to the FRAME's document and never reaches the
     * listener above — zoom worked everywhere on the stage EXCEPT over the
     * thing you were trying to zoom (the reviewer, 2026-08-13: "when you try to zoom
     * while your mouse is inside of a screen design"). The frame is
     * same-origin, so the gesture is caught in there and forwarded out.
     *
     * A plain wheel is deliberately left alone: inside the frame it scrolls
     * the screen, which is the whole point of an interactive stage.
     */
    const framed = new Map<Document, () => void>();
    const attachFrames = () => {
      for (const frame of Array.from(el.querySelectorAll("iframe"))) {
        try {
          const doc = frame.contentDocument;
          if (!doc?.body || framed.has(doc)) continue;
          doc.addEventListener("wheel", onWheel, { passive: false });
          doc.addEventListener("gesturestart", onStart);
          doc.addEventListener("gesturechange", onChange);
          doc.addEventListener("gestureend", onEnd);
          framed.set(doc, () => {
            doc.removeEventListener("wheel", onWheel);
            doc.removeEventListener("gesturestart", onStart);
            doc.removeEventListener("gesturechange", onChange);
            doc.removeEventListener("gestureend", onEnd);
          });
        } catch {
          /* cross-origin — nothing to listen to */
        }
      }
    };
    const detachFrames = () => {
      for (const off of framed.values()) off();
      framed.clear();
    };
    // The frame boots after this effect runs, and re-navigates as the reviewer
    // walks the flow, so a one-shot attach would miss it.
    attachFrames();
    const frameSweep = window.setInterval(attachFrames, 500);

    if (!("GestureEvent" in window)) {
      return () => {
        window.clearInterval(frameSweep);
        el.removeEventListener("wheel", onWheel);
        detachFrames();
      };
    }
    el.addEventListener("gesturestart", onStart);
    el.addEventListener("gesturechange", onChange);
    el.addEventListener("gestureend", onEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onStart);
      el.removeEventListener("gesturechange", onChange);
      el.removeEventListener("gestureend", onEnd);
      detachFrames();
    };
    // The stage only exists while a screen is selected — (re)attach when it
    // appears (the selection is healed just after the first slides mount).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(sel)]);

  // Selecting a thread whose pin is scrolled out of the frame brings the
  // content back to it — the pin is the reviewer's bookmark into the page.
  useEffect(() => {
    if (!comments.selectedId || !sel) return;
    const th = comments.threads.find((t) => t.id === comments.selectedId);
    if (!th || th.anchor.type !== "screen" || th.anchor.screenId !== sel.screen.id) return;
    const api = scrollApiRef.current;
    if (!api) return;
    const top = api.get();
    const dy = th.anchor.dy;
    // Smooth only when visible: hidden pages never run scroll animations.
    if (dy < top + 48 || dy > top + sel.h - 48)
      api.to(Math.max(0, dy - sel.h * 0.4), document.visibilityState !== "hidden");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments.selectedId]);

  // Screen box's rendered offset within the stage, so comment pins (stored in
  // unscaled screen-space) can be projected onto it. Re-measured on stage
  // scroll too — a zoomed-in screen overflows the stage and scrolls under it.
  const measureBox = () => {
    const stageEl = stageRef.current;
    const boxEl = boxRef.current;
    if (!stageEl || !boxEl) return;
    const sr = stageEl.getBoundingClientRect();
    const br = boxEl.getBoundingClientRect();
    setBox({ x: br.left - sr.left, y: br.top - sr.top });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(measureBox, [stage, scale, selectedScreenId]);

  const screenThreads = sel
    ? comments.threads.filter((t) => t.anchor.type === "screen" && t.anchor.screenId === sel.screen.id)
    : [];
  // Only pins made on the page as it stands are drawn over it; the rest wait in
  // the "made elsewhere" list (an open one still shows, so the list can open it).
  // A pin made at another device size (the board's Web · iPhone · Android
  // control) belongs to that frame's layout, so it waits in the list too.
  const otherSize = (t: CommentThread) => !!sel && parkedAt(t.anchor, sel.w);
  const isHere = (t: CommentThread) => pinIsHere(t.anchor, here.place, here.off) && !otherSize(t);
  const slideThreads = screenThreads.filter((t) => t.id === comments.selectedId || isHere(t));
  const elsewhere = screenThreads.filter((t) => !isHere(t) && (!t.resolved || comments.showResolved));
  // Project content-space anchors into the visible frame; pins whose spot is
  // scrolled away park at the frame's edge instead of drifting over the stage.
  // A pin that records where it was made is placed from the page's own pixels
  // (scaled across if the page was wider or narrower then). One made on another
  // device's layout sits on the element it points at (pin-target.ts).
  const anchorToLocal = (a: CommentAnchor): Point => {
    if (a.type !== "screen") return { x: 0, y: 0 };
    const g = a.seen ? frameGeom() : null;
    if (a.seen && g) {
      const k = g.k * (g.vw / Math.max(1, a.seen.vw));
      return { x: g.offX + a.seen.x * k, y: clamp(g.offY + a.seen.y * k - scrollTop, 6, (sel?.h ?? 0) - 6) };
    }
    // Pinned at another size and not found on this one: held at the frame's
    // top-right while it is open. Found: on the element it points at.
    const spot = sel ? spotFor(a, sel.w) : { dx: a.dx, dy: a.dy };
    if (!spot) return { x: (sel?.w ?? 0) - 30, y: 72 };
    return { x: spot.dx, y: clamp(spot.dy - scrollTop, 6, (sel?.h ?? 0) - 6) };
  };
  const moveSlidePin = (id: string, ddx: number, ddy: number) => {
    const t = comments.threads.find((x) => x.id === id);
    const g = frameGeom();
    if (t?.anchor.type === "screen" && t.anchor.seen && g) {
      const k = g.k * (g.vw / Math.max(1, t.anchor.seen.vw));
      comments.onMoveSeen(id, ddx / k, ddy / k);
    } else if (t?.anchor.type === "screen" && sel && madeAtOtherSize(t.anchor, sel.w)) {
      // Dragged out of its parking spot: put down here, at this frame's size.
      const at = anchorToLocal(t.anchor);
      comments.onReplant(id, at.x + ddx, at.y + scrollTop + ddy, sel.w);
    } else comments.onMove(id, ddx, ddy);
  };

  return (
    <div className="rv-slides">
      {/* Stage */}
      <section className="rv-slides-stagewrap">
        {sel && selFlow ? (
          <>
            <div className="rv-slides-stage-head">
              <div className="rv-main">
                <div className="rv-eyebrow">
                  {selFlow.flow.section ? `${selFlow.flow.section} · ` : ""}
                  {selFlow.flow.title}
                </div>
                <h2>{sel.screen.title}</h2>
              </div>
              <ScreenReviewBar
                status={screenStatus(sel.screen.id)}
                entry={screenEntry(sel.screen.id)}
                onSet={(status) => setScreen(sel.screen.id, { status })}
              />
              <div className="rv-pager">
                <button
                  type="button"
                  onClick={() => onStep(-1)}
                  disabled={index <= 0}
                  aria-label="Previous screen"
                  className="rv-btn-icon"
                >
                  <CaretLeft size={14} />
                </button>
                <span className="rv-pager-label">
                  {index + 1} / {total}
                </span>
                <button
                  type="button"
                  onClick={() => onStep(1)}
                  disabled={index >= total - 1}
                  aria-label="Next screen"
                  className="rv-btn-icon"
                >
                  <CaretRight size={14} />
                </button>
              </div>
            </div>
            <div ref={outerRef} className="rv-slides-stage-outer">
              <div ref={stageRef} className="rv-slides-stage" onScroll={measureBox}>
                {/* Screen + its events travel as one centered block, so the
                    event cards sit directly below the frame like the canvas. */}
                <div style={{ margin: "auto", flexShrink: 0 }}>
                <div
                  ref={boxRef}
                  className="rv-slides-framebox"
                  data-presence-surface={`slides:${sel.screen.id}`}
                  data-presence-scale={scale}
                  style={{ position: "relative", width: sel.w * scale, height: sel.h * scale, margin: 0 }}
                >
                  <div style={{ width: sel.w, height: sel.h, transform: `scale(${scale})`, transformOrigin: "top left" }}>
                    <ScreenFrame
                      key={frameKey}
                      screen={sel.screen}
                      index={sel.index}
                      total={selFlow.screens.length}
                      off={off}
                      offFlag={screenOffFlag(off, selFlow.flow, sel.screen)}
                      w={sel.w}
                      h={sel.h}
                      status={screenStatus(sel.screen.id)}
                      live
                      interactive
                      liveViewport={liveViewport}
                      scrollApi={scrollApiRef}
                      captureApi={frameRef}
                      onScrollChange={setScrollTop}
                      onNavigate={onFrameNavigate}
                      onInteract={onFrameInteract}
                    />
                  </div>
                  {/* Comment-mode capture layer: intercepts clicks on the screen to
                      drop a pin. Pins record content coordinates (click + scroll),
                      and the wheel forwards into the frame so a reviewer can still
                      scroll to the spot they want to mark. */}
                  {comments.commentMode ? (
                    <div
                      className="rv-slide-capture"
                      style={{ cursor: comments.commentCursor }}
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        comments.onDropPin(
                          (e.clientX - rect.left) / scale,
                          (e.clientY - rect.top) / scale + (scrollApiRef.current?.get() ?? 0),
                        );
                      }}
                      onWheel={(e) => {
                        // ctrl/⌘ wheel is the zoom gesture — the stage-outer
                        // native listener owns it; don't also scroll the frame.
                        if (e.ctrlKey || e.metaKey) return;
                        const api = scrollApiRef.current;
                        if (api) api.to(api.get() + e.deltaY);
                      }}
                    />
                  ) : null}
                </div>
                {/* The screen's events, directly below the frame — same stack
                    the canvas shows (events-ui.tsx). */}
                {events ? (
                  <div className="rv-slides-events" style={{ width: sel.w * scale }}>
                    <ScreenEvents
                      events={events.forScreen(sel.screen.id)}
                      scope={`“${sel.screen.title}”`}
                      reviewerName={events.reviewerName}
                      onSetReviewerName={events.onSetReviewerName}
                      onAdd={(kind, body, author) => events.onAdd(sel.screen.id, kind, body, author)}
                      onRemove={events.onRemove}
                    />
                  </div>
                ) : null}
                </div>
              </div>

              {/* Comment pins, composer, and thread (screen-space, above the stage). */}
              <CommentsOverlay
                transform={{ x: box.x, y: box.y, scale }}
                size={stage}
                threads={slideThreads}
                showComments={comments.showComments}
                showResolved={comments.showResolved}
                reviewerName={comments.reviewerName}
                people={comments.people}
                myEmail={comments.myEmail}
                unread={comments.unread}
                onSetReviewerName={comments.onSetReviewerName}
                pending={comments.pending}
                onCancelPending={comments.onCancelPending}
                onCreate={comments.onCreate}
                selectedId={comments.selectedId}
                onSelect={comments.onSelect}
                onReply={comments.onReply}
                onRemoveReply={comments.onRemoveReply}
                onResolve={comments.onResolve}
                onRemove={comments.onRemove}
                onMove={moveSlidePin}
                onCopyLink={comments.onCopyLink}
                anchorToWorld={anchorToLocal}
                seenHref={comments.seenHref}
                madeInOf={(t) => comments.madeInOf?.(t, sel.w)}
                elsewhereOf={(t) =>
                  isHere(t)
                    ? undefined
                    : t.anchor.type === "screen" && t.anchor.seen
                      ? `Made on another page: ${seenLabel(t.anchor.seen)}`
                      : otherSize(t)
                        ? `Pinned in ${VIEW_LABEL[madeInView(t.anchor)]}`
                        : "Made on another page: this screen, before the walk"
                }
              />

              {comments.showComments && elsewhere.length > 0 ? (
                <ElsewhereList
                  threads={elsewhere}
                  off={here.off}
                  frameW={sel.w}
                  selectedId={comments.selectedId}
                  onSelect={comments.onSelect}
                />
              ) : null}

            </div>
          </>
        ) : (
          <div className="rv-slides-empty">This page has no screens yet.</div>
        )}
      </section>
    </div>
  );
}

/** The comments on this screen that were made on another page than the one the
 *  stage shows right now: further into the walk, or back on the screen itself
 *  while the reviewer is somewhere else. Listed, never pinned over the wrong page. */
function ElsewhereList({
  threads,
  off,
  frameW,
  selectedId,
  onSelect,
}: {
  threads: CommentThread[];
  off: boolean;
  frameW: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = (t: CommentThread) =>
    t.anchor.type === "screen" && t.anchor.seen
      ? seenLabel(t.anchor.seen)
      : parkedAt(t.anchor, frameW)
        ? `Pinned in ${VIEW_LABEL[madeInView(t.anchor)]}`
        : "This screen, before the walk";
  const n = threads.length;
  const sized = threads.filter((t) => parkedAt(t.anchor, frameW)).length;
  return (
    <div className="rv-elsewhere">
      <button
        type="button"
        className="rv-elsewhere-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {n} {n === 1 ? "comment" : "comments"}{" "}
        {sized === n ? "pinned in another view" : off ? "on other pages" : "made further into this walk"}
      </button>
      {open ? (
        <ul className="rv-elsewhere-list">
          {threads.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                className={selectedId === t.id ? "is-selected" : undefined}
                onClick={() => onSelect(selectedId === t.id ? null : t.id)}
              >
                <span className="rv-elsewhere-where">{label(t)}</span>
                <span className="rv-elsewhere-body">
                  {t.author}: {t.body}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
