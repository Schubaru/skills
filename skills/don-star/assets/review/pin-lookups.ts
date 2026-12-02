// The board's look-ups for pins (pin-target.ts), run in the background for the
// page on screen:
//
//  - a pin that doesn't yet know what it points at (made on the canvas, or
//    before targets were recorded) learns it, booted at the size it was made,
//    whichever view that is: the board keeps both views' frames (`views`);
//  - a pin that knows its target is found on the layout on screen, and the
//    spot it was found at is kept on the comment, so every viewer after the
//    first sees it placed without booting anything.
//
// A pin made before widths were recorded counts as made in Web view (where.ts
// `madeInView`): its target look-up runs at the Web frame's width and stamps
// that width on it.
//
// One invisible boot per screen and view serves every pin on it. A look-up that
// comes back empty isn't retried until the pin, the width or the screen's code moves.

import { useEffect, useRef } from "react";
import { seededSrc } from "../review-seed";
import { withOff, type OffSet } from "../review-flags";
import type { ScreenLayout } from "./layout";
import { FRAME_CHROME_H, LIVE_VIEWPORTS, type CommentAnchor, type CommentThread, type PinSpot, type PinTarget, type ViewportMode } from "./model";
import { findTarget, frameToPage, needsLookup, pageToFrame, targetAt, withPage } from "./pin-target";
import { versionFor } from "./screen-versions";

type Locate = (
  id: string,
  at: { dx: number; dy: number; fw?: number },
  found: { target?: PinTarget; spot?: [string, PinSpot]; fw?: number },
) => void;

/** One device's frames on this page, by screen id, and its live viewport. */
export type PinView = { device: ViewportMode; screens: Map<string, ScreenLayout>; viewport: { w: number; h: number } };

type Job = { view: PinView; sl: ScreenLayout; src: string; v: string; pins: { t: CommentThread; a: CommentAnchor & { type: "screen" }; kind: "target" | "spot" }[] };

export function usePinLookups({
  threads,
  views,
  off,
  locate,
}: {
  threads: CommentThread[];
  /** The view on screen, and the other one. */
  views: { here: PinView; there: PinView };
  off: OffSet;
  locate: Locate;
}): void {
  const tried = useRef(new Set<string>());
  const locateRef = useRef(locate);
  locateRef.current = locate;

  useEffect(() => {
    const { here, there } = views;
    const web = here.device === "desktop" ? here : there;
    const srcOf = (sl: ScreenLayout) =>
      sl.screen.source.kind === "url" ? seededSrc(withOff(sl.screen.source.src, off), sl.screen.source.seed) : null;
    const jobs = new Map<string, Job>();
    for (const t of threads) {
      const a0 = t.anchor;
      if (a0.type !== "screen" || t.resolved || a0.seen) continue;
      const sl = here.screens.get(a0.screenId);
      const src = sl && srcOf(sl);
      if (!sl || !src) continue;
      const fw = a0.fw ?? web.screens.get(a0.screenId)?.w;
      if (!fw) continue;
      const a = { ...a0, fw };
      const v = versionFor(src) ?? "";
      const kind = needsLookup(a, sl.w, v);
      if (!kind) continue;
      // A target is read where the pin was made; a spot, on the frame on screen.
      const view = kind === "target" ? [here, there].find((x) => Math.abs((x.screens.get(a.screenId)?.w ?? -9) - fw) <= 1) : here;
      const vsl = view?.screens.get(a.screenId);
      const vsrc = vsl && srcOf(vsl);
      if (!view || !vsl || !vsrc) continue;
      const key = `${t.id}:${kind}:${Math.round(vsl.w)}:${a.dx}:${a.dy}:${v}`;
      if (tried.current.has(key)) continue;
      tried.current.add(key);
      const jobKey = `${view.device}:${vsl.screen.id}`;
      const job = jobs.get(jobKey) ?? { view, sl: vsl, src: vsrc, v, pins: [] };
      job.pins.push({ t, a, kind });
      jobs.set(jobKey, job);
    }
    for (const { view, sl, src, v, pins } of jobs.values()) {
      const vp = sl.screen.device === "phone" ? LIVE_VIEWPORTS.mobile : view.viewport;
      const k = sl.w / vp.w;
      const pageH = Math.max(1, Math.round((sl.h - FRAME_CHROME_H) / k));
      const fwKey = String(Math.round(sl.w));
      void withPage(src, { w: vp.w, h: pageH }, (win) => {
        for (const { t, a, kind } of pins) {
          if (a.type !== "screen") continue;
          const t0 = t.anchor.type === "screen" ? t.anchor : a;
          const at = { dx: t0.dx, dy: t0.dy, fw: t0.fw };
          if (kind === "target") {
            const p = frameToPage(a.dx, a.dy, k);
            const target = targetAt(win, p.x, p.y);
            // An unrecorded pin learns the width it was read at with its target.
            if (target) locateRef.current(t.id, at, t0.fw ? { target } : { target, fw: a.fw });
          } else if (a.target) {
            const pos = findTarget(win, a.target);
            const spot: PinSpot = pos ? { ...pageToFrame(pos.x, pos.y, k), v } : { dx: 0, dy: 0, v, miss: true };
            locateRef.current(t.id, at, { spot: [fwKey, spot] });
          }
        }
      });
    }
  }, [threads, views, off]);
}
