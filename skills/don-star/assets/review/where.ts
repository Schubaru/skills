// Where a live page REALLY is, so a comment lands on the page it was made on.
//
// A slides frame is the real app: a reviewer can click through it to a page the
// board has no screen for, or to a state that shares its url (the /intake
// questions all live on one path; the step is in storage). The board can't
// follow either, so a pin dropped there used to save against the screen the
// walk STARTED on, and showed up on the wrong pixels. Now the frame's own place
// (its route and its heading) is read at pin time; when it isn't the screen's,
// the comment records it (`anchor.seen`), and a pin is drawn only over the
// place it was made on.

import type { CommentAnchor, SeenAt } from "./model";
import { routeKey, urlFitsSrc } from "./nav";

/** A page as a reviewer sees it: its route and its main heading. The heading is
 *  what tells two states of one url apart. */
export type Place = { url: string; heading?: string };

const HEADING_MAX = 140;

function clean(text: string | null | undefined): string | undefined {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, HEADING_MAX) : undefined;
}

/** The first heading a person would read: a visible h1, else a visible h2, else
 *  the document title. Never throws (a cross-origin frame reads as null). */
export function readPlace(win: Window | null | undefined): Place | null {
  try {
    if (!win) return null;
    const doc = win.document;
    const url = win.location.pathname + win.location.search;
    for (const sel of ["h1", "h2"]) {
      for (const el of Array.from(doc.querySelectorAll<HTMLElement>(sel))) {
        if (el.getClientRects().length === 0) continue;
        const h = clean(el.textContent);
        if (h) return { url, heading: h };
      }
    }
    return { url, heading: clean(doc.title) };
  } catch {
    return null;
  }
}

/** Same page: same route (cosmetic params ignored) and the same heading. */
export function samePlace(a: Place, b: Place): boolean {
  return routeKey(a.url) === routeKey(b.url) && (a.heading ?? "") === (b.heading ?? "");
}

/**
 * Has the live page walked off the screen it was opened as? Off when its route
 * no longer fits the screen's src, or when the reviewer has interacted with it
 * (`baseHeading` is the heading at their first touch; undefined = untouched)
 * and the heading has changed since.
 */
export function isOffScreen(place: Place, src: string, baseHeading: string | null | undefined): boolean {
  if (!urlFitsSrc(place.url, src)) return true;
  return baseHeading !== undefined && (place.heading ?? null) !== baseHeading;
}

/** Is this pin drawn over the page as it stands? A pin that records where it
 *  was made shows only there; one that doesn't belongs to the screen at rest. */
export function pinIsHere(anchor: CommentAnchor, here: Place | null, off: boolean): boolean {
  if (anchor.type !== "screen") return true;
  if (!anchor.seen) return !off;
  return here != null && samePlace(anchor.seen, here);
}

/** What a thread says about where it was made: the heading, else the path. */
export function seenLabel(seen: SeenAt): string {
  return seen.heading ?? (seen.url.split("?")[0] || seen.url);
}

/** The board frames a screen at the size of the device picked (Web, iPhone,
 *  Android), and a pin's `dx`/`dy` belong to the frame it was made on. Was this
 *  one made at another size? A pin from before sizes were recorded tells on
 *  itself when its spot lies past this frame's right edge. */
export function madeAtOtherSize(anchor: CommentAnchor, frameW: number): boolean {
  if (anchor.type !== "screen" || anchor.seen) return false;
  if (anchor.fw) return Math.abs(anchor.fw - frameW) > 1;
  return anchor.dx > frameW + 1;
}

/** Wider than any phone: the board's Web view. */
const PHONE_MAX_W = 700;

/** Which of the board's views a pin was made in, to name it and switch to it.
 *  An unrecorded pin only reads as another size when it is wider, so Web. */
export function madeInView(anchor: CommentAnchor): "desktop" | "mobile" {
  return anchor.type === "screen" && anchor.fw && anchor.fw < PHONE_MAX_W ? "mobile" : "desktop";
}

export const VIEW_LABEL = { desktop: "Web view", mobile: "phone view" } as const;
