// Dev mode — PICKING, shared by the two tools that point at a live element: the dev panel
// (overlay.tsx) and the Design island (design-island.tsx). One implementation of "what is
// under the cursor, in whichever document owns it", one selection, one stale check.

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { nearestComposite } from "./inspect";
import { frameAtPoint, frameScale, frameTarget, isStale, pageTarget, toFramePoint, toScreenRect, visibleRect, type DevTarget } from "./target";

export type Pick = { t: DevTarget; el: Element };

export function usePicker(mode: "page" | "board", rootRef: RefObject<HTMLElement | null>) {
  const [picking, setPicking] = useState(true);
  /** A frame we asked to boot. Only a label — the frame reports itself ready
   *  by simply becoming pickable. */
  const [booting, setBooting] = useState(false);
  const [hover, setHover] = useState<Pick | null>(null);
  const [sel, setSel] = useState<Pick | null>(null);
  /** Resolves a screen point to the element under it, in whichever document
   *  owns it. One implementation for both modes: an iframe is opaque to
   *  `elementsFromPoint`, so hitting one means stepping into its document and
   *  asking again in its own coordinates. */
  const pickAt = useCallback(
    (clientX: number, clientY: number): { t: DevTarget; el: Element } | null => {
      // Frames first, and by geometry — see target.ts on why hit-testing
      // can't find them.
      const frame = frameAtPoint(document, clientX, clientY, rootRef.current);
      if (frame) {
        const t = frameTarget(frame);
        if (!t) return null;
        const p = toFramePoint(frame, clientX, clientY);
        const el = t.doc.elementFromPoint(p.x, p.y);
        return el ? { t, el } : null;
      }
      // Board chrome is not the thing under review — say nothing rather than
      // describe the canvas the reviewer is standing on.
      if (mode === "board") return null;
      const top = document.elementsFromPoint(clientX, clientY).find((e) => !rootRef.current?.contains(e));
      return top ? { t: pageTarget(), el: top } : null;
    },
    [mode, rootRef],
  );

  /** Which frame owns a document, for events that arrive from inside one. */
  const frameOwning = useCallback((doc: Document): HTMLIFrameElement | null => {
    for (const frame of Array.from(document.querySelectorAll("iframe"))) {
      try {
        if (frame.contentDocument === doc) return frame;
      } catch {
        /* cross-origin */
      }
    }
    return null;
  }, []);

  /** Most board frames are a cached bitmap, not a running app — that's what
   *  keeps the canvas fast (snapshot-cache.ts). There is nothing to inspect in
   *  a picture, so pointing at one in dev mode presses its own "Go live"
   *  button and the app boots underneath. Pressing the board's real control,
   *  rather than reaching into the frame's state, keeps one path to live. */
  const bootIfSnapshot = useCallback((clientX: number, clientY: number): boolean => {
    const hit = document.elementsFromPoint(clientX, clientY).find((e) => e.classList.contains("rv-snap"));
    const goLive = hit?.closest(".rv-screen-frame")?.querySelector<HTMLButtonElement>(".rv-live-badge.is-action");
    if (!goLive) return false;
    goLive.click();
    return true;
  }, []);

  // --- picking ---------------------------------------------------------------
  //
  // ⚠ NO event-swallowing overlay. The first build put a full-screen catcher
  // over everything while picking, which meant the board's canvas never saw a
  // wheel or a pointerdown: ⌘-scroll fell through to the BROWSER's page zoom
  // and panning stopped working entirely. So nothing is intercepted globally.
  // Instead we listen, in the capture phase, on each document that can own an
  // element — the host, plus every same-origin frame — and block only the one
  // event that would otherwise activate the app: a click that didn't move.
  //
  // Everything else (wheel, drag, pinch) reaches the board untouched, which is
  // why zoom and pan behave normally with dev mode open.
  useEffect(() => {
    if (!picking) return;
    const down = { x: 0, y: 0 };
    const attached = new Map<Document, () => void>();

    /** The element an event points at. Inside a frame the event's own target
     *  IS the answer and needs no geometry; on the host we hit-test, because
     *  over a canvas frame the target is board chrome (target.ts). */
    const resolve = (e: MouseEvent, doc: Document): { t: DevTarget; el: Element } | null => {
      if (doc !== document) {
        const frame = frameOwning(doc);
        const t = frame ? frameTarget(frame) : pageTarget();
        const el = e.target as Element | null;
        return t && el && el.nodeType === 1 ? { t, el } : null;
      }
      return pickAt(e.clientX, e.clientY);
    };

    const inPanel = (e: Event) => e.target instanceof Node && !!rootRef.current?.contains(e.target);

    const onMove = (e: MouseEvent, doc: Document) => {
      // Over our own panel there is nothing to pick, and highlighting whatever
      // happens to be behind it would be a lie about where the cursor is.
      if (inPanel(e)) return setHover(null);
      const hit = resolve(e, doc);
      setHover(hit);
      if (hit) setBooting(false);
    };

    const onDown = (e: MouseEvent) => {
      down.x = e.clientX;
      down.y = e.clientY;
    };

    const onClick = (e: MouseEvent, doc: Document) => {
      if (inPanel(e)) return;
      // A drag is a pan, not a pick. Without this, panning the canvas from
      // over a frame would select whatever the gesture happened to end on.
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const hit = resolve(e, doc);
      if (!hit) {
        // A cached frame is a picture; press its own "Go live" and stay in
        // picking mode so the next click lands on the real thing.
        if (doc === document && bootIfSnapshot(e.clientX, e.clientY)) setBooting(true);
        return;
      }
      // Only now do we swallow it — picking a button must not press it.
      e.preventDefault();
      e.stopPropagation();
      setSel(hit);
      setBooting(false);
      // Picking STAYS ON. Selecting used to switch it off, which meant every
      // second element cost a trip to the toolbar (the reviewer: "it seems to be stuck
      // until I unstick it"). Esc or the Pick button ends it.
    };

    const attach = (doc: Document) => {
      if (attached.has(doc)) return;
      const move = (e: Event) => onMove(e as MouseEvent, doc);
      const click = (e: Event) => onClick(e as MouseEvent, doc);
      doc.addEventListener("mousemove", move, true);
      doc.addEventListener("pointerdown", onDown as EventListener, true);
      doc.addEventListener("click", click, true);
      // Inline, not a class: a framed document has none of our stylesheets,
      // and the cursor is how picking announces itself in there too.
      const cursor = doc.documentElement.style.cursor;
      doc.documentElement.style.cursor = "crosshair";
      attached.set(doc, () => {
        doc.removeEventListener("mousemove", move, true);
        doc.removeEventListener("pointerdown", onDown as EventListener, true);
        doc.removeEventListener("click", click, true);
        doc.documentElement.style.cursor = cursor;
      });
    };

    /** The host plus every same-origin frame. A click inside an interactive
     *  frame (the slides stage) never reaches the parent, so listening only on
     *  the host would make picking silently dead there. */
    const sweep = () => {
      attach(document);
      for (const frame of Array.from(document.querySelectorAll("iframe"))) {
        if (rootRef.current?.contains(frame)) continue;
        try {
          const doc = frame.contentDocument;
          if (doc?.body) attach(doc);
        } catch {
          /* cross-origin — nothing to listen to */
        }
      }
    };
    sweep();
    // Frames boot, remount and get virtualized away while picking is on; a
    // one-shot attach would miss every frame that arrived after.
    const id = window.setInterval(sweep, 400);

    const onKey = (e: KeyboardEvent) => {
      // An Escape inside the tool (a field, a menu, a picker) belongs to that control.
      if (e.key === "Escape" && !inPanel(e)) {
        setPicking(false);
        setBooting(false);
        setHover(null);
      }
    };
    window.addEventListener("keydown", onKey, true);

    return () => {
      window.clearInterval(id);
      window.removeEventListener("keydown", onKey, true);
      for (const detach of attached.values()) detach();
    };
  }, [picking, pickAt, bootIfSnapshot, frameOwning, rootRef]);

  // A frame can remount under us (the board virtualizes, the app navigates).
  // Holding a detached element would freeze the panel on a screen that is no
  // longer there, so the selection is dropped the moment it goes stale.
  useEffect(() => {
    const id = window.setInterval(() => {
      if (sel && isStale(sel.t, sel.el)) setSel(null);
    }, 500);
    return () => window.clearInterval(id);
  }, [sel]);

  return { picking, setPicking, booting, setBooting, hover, setHover, sel, setSel, pickAt, bootIfSnapshot };
}

/** Rects are polled rather than observed: inside the board the element hasn't
 *  moved at all — the CANVAS has, by a transform on an ancestor of the frame,
 *  which no ResizeObserver or scroll event on the element will ever report.
 *  One rAF with change detection covers pans, zooms, scrolls and reflows with
 *  one mechanism and no re-render when nothing moved. */
export function useRects(pair: { t: DevTarget; el: Element } | null): { rect: DOMRect; scale: number; clip: DOMRect | null } | null {
  const [state, setState] = useState<{ rect: DOMRect; scale: number; clip: DOMRect | null } | null>(null);
  const last = useRef("");

  useEffect(() => {
    if (!pair) {
      last.current = "";
      setState(null);
      return;
    }
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (isStale(pair.t, pair.el)) return;
      const rect = toScreenRect(pair.t, pair.el);
      const scale = pair.t.frame ? frameScale(pair.t.frame) : 1;
      // A framed element is only visible through its frame's window; the rest
      // of it is scrolled or clipped away, and an outline drawn across the
      // board's toolbar describes nothing.
      const clip = pair.t.frame ? visibleRect(pair.t.frame) : null;
      const key = `${rect.left}|${rect.top}|${rect.width}|${rect.height}|${scale}|${clip?.top}|${clip?.height}`;
      if (key === last.current) return;
      last.current = key;
      setState({ rect, scale, clip });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pair]);

  return state;
}
/** `<Button> button.rounded-full` — component first, then a CSS-selector-shaped
 *  name a dev can paste into their own devtools. */
export function describe(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const owner = nearestComposite(el);
  const classes = Array.from(el.classList).slice(0, 2).map((c) => `.${c}`).join("");
  const rest = el.classList.length > 2 ? `+${el.classList.length - 2}` : "";
  return `${owner ? `<${owner.name}> ` : ""}${tag}${classes}${rest}`;
}
/** Overlap of two screen rects, or null when they don't meet. */
export function intersect(a: DOMRect, b: DOMRect): DOMRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) return null;
  return new DOMRect(left, top, right - left, bottom - top);
}