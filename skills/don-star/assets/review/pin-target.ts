// What a pin POINTS AT, so it can follow that element across the board's
// device control (Web · iPhone · Android).
//
// A pin's `dx`/`dy` are a spot on one frame's layout. The phone and Web
// layouts of a screen put the same button in different places, so a pin made
// on one used to wait in the "pinned in another view" list on the other
// (where.ts `madeAtOtherSize`). Now the pin also records the element under it
// (`anchor.target`: what it is, which one of its kind, and where inside it),
// and the board looks that element up in the other layout and keeps the spot
// it found per frame width (`anchor.at`). An element the other layout doesn't
// have keeps the pin parked, as before.
//
// Both lookups need a live page. The slides stage hands over its own (the page
// the reviewer actually clicked); everything else boots the screen's seeded
// url in an invisible iframe, one at a time (`bootPage`).

import type { CommentAnchor, PinTarget } from "./model";
import { FRAME_CHROME_H } from "./model";
import { madeAtOtherSize } from "./where";

/** The page starts under the frame's title bar and top border. Frame units →
 *  page CSS px divide by `k` (frame width / the page's viewport width). */
const PAGE_TOP = FRAME_CHROME_H - 1.5;

export function frameToPage(dx: number, dy: number, k: number): { x: number; y: number } {
  return { x: dx / k, y: Math.max(0, dy - PAGE_TOP) / k };
}

export function pageToFrame(x: number, y: number, k: number): { dx: number; dy: number } {
  return { dx: Math.round(x * k), dy: Math.round(y * k + PAGE_TOP) };
}

const TEXT_MAX = 120;
/** Elements a person would say they tapped. Anything else walks up to one. */
const NAMED = new Set(["a", "button", "input", "select", "textarea", "label", "img", "svg", "h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "td", "th", "span", "strong", "em", "small", "figcaption", "summary", "dt", "dd"]);

const clean = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

function isVisible(el: Element): boolean {
  if (el.getClientRects().length === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

type Sig = Omit<PinTarget, "nth" | "fx" | "fy">;

/** What tells this element apart from its neighbours, in words that survive a
 *  layout change: its tag, its short text, its label, its link or picture. */
function signature(el: Element): Sig | null {
  const tag = el.tagName.toLowerCase();
  const text = clean(el.textContent);
  const label = clean(el.getAttribute("aria-label")) || clean(el.getAttribute("alt")) || clean(el.getAttribute("placeholder")) || clean(el.getAttribute("title"));
  const testid = el.getAttribute("data-testid") ?? undefined;
  const href = tag === "a" ? (el.getAttribute("href") ?? undefined) : undefined;
  const src = tag === "img" ? (el.getAttribute("src") ?? undefined) : undefined;
  const sig: Sig = { tag };
  if (text && text.length <= TEXT_MAX) sig.text = text;
  if (label) sig.label = label.slice(0, TEXT_MAX);
  if (testid) sig.testid = testid;
  if (href) sig.href = href;
  if (src) sig.src = src;
  // A box with nothing to name it by can't be found again.
  return sig.text || sig.label || sig.testid || sig.href || sig.src ? sig : null;
}

const sameSig = (a: Sig, b: Sig): boolean =>
  a.tag === b.tag && a.text === b.text && a.label === b.label && a.testid === b.testid && a.href === b.href && a.src === b.src;

/** Every visible element with this signature, in document order. A responsive
 *  page often renders both layouts and hides one: hidden copies don't count. */
function matches(doc: Document, sig: Sig): Element[] {
  /* A link target without an href (a live page's, live-layer.tsx) is found by its words alone. */
  const loose = (s: Sig): Sig => (sig.tag === "a" && sig.href === undefined ? { ...s, href: undefined } : s);
  return Array.from(doc.getElementsByTagName(sig.tag)).filter((el) => isVisible(el) && sameSig(loose(signature(el) ?? { tag: "" }), sig));
}

/** The element under a point of the page (page CSS px, scroll included), as a
 *  target. Undefined when nothing there can be named. Scrolls the page so the
 *  point is on screen, which is why the board never passes its visible stage. */
export function targetAt(win: Window, x: number, y: number, scroll = true): PinTarget | undefined {
  try {
    const doc = win.document;
    if (scroll && (y < win.scrollY || y > win.scrollY + win.innerHeight)) win.scrollTo(0, Math.max(0, y - win.innerHeight / 2));
    let el: Element | null = doc.elementFromPoint(x - win.scrollX, y - win.scrollY);
    // Up to the first element a person would name, with a name it can be found by.
    let sig: Sig | null = null;
    while (el && el !== doc.body) {
      const tag = el.tagName.toLowerCase();
      const s = NAMED.has(tag) || el.hasAttribute("aria-label") || el.hasAttribute("data-testid") || el.getAttribute("role") ? signature(el) : null;
      if (s) {
        sig = s;
        break;
      }
      el = el.parentElement;
    }
    if (!el || !sig) return undefined;
    const nth = matches(doc, sig).indexOf(el);
    if (nth < 0) return undefined;
    const r = el.getBoundingClientRect();
    const fx = r.width ? (x - win.scrollX - r.left) / r.width : 0.5;
    const fy = r.height ? (y - win.scrollY - r.top) / r.height : 0.5;
    return { ...sig, nth, fx: round3(fx), fy: round3(fy) };
  } catch {
    return undefined;
  }
}

/** The same target found by its words alone: a link's href dropped (it carries the viewer's
 *  own params on a live page, live-layer.tsx), and which-one-of-them counted again. */
export function withoutHref(win: Window, t: PinTarget): PinTarget {
  if (t.tag !== "a" || !t.href || !(t.text || t.label)) return t;
  const el = matches(win.document, t)[t.nth];
  const loose: PinTarget = { ...t, href: undefined };
  const nth = el ? matches(win.document, loose).indexOf(el) : -1;
  return nth < 0 ? t : { ...loose, nth };
}

const round3 = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;

/** Where a target sits on this page (page CSS px), or null when this layout has
 *  no such element. The same position inside it, so a pin on a card's corner
 *  stays on that corner. */
export function findTarget(win: Window, t: PinTarget): { x: number; y: number } | null {
  try {
    const found = matches(win.document, t);
    const el = found[t.nth] ?? (found.length === 1 ? found[0] : undefined);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + win.scrollX + r.width * t.fx, y: r.top + win.scrollY + r.height * t.fy };
  } catch {
    return null;
  }
}

/** The spot this anchor has on a frame `fw` wide: its own, one found for that
 *  width, or null (parked: not looked up yet, or not on that layout). */
export function spotFor(anchor: CommentAnchor, fw: number): { dx: number; dy: number } | null {
  if (anchor.type !== "screen" || anchor.seen) return null;
  const own = anchor.fw ? Math.abs(anchor.fw - fw) <= 1 : anchor.dx <= fw + 1;
  if (own) return { dx: anchor.dx, dy: anchor.dy };
  const s = anchor.at?.[String(Math.round(fw))];
  if (!s || s.miss) return null;
  // Found against older code it is still the best guess until looked up again.
  return { dx: s.dx, dy: s.dy };
}

/** Does this anchor still owe a look-up, viewed on a frame `fw` wide? A pin
 *  that doesn't know its target owes one first, looked up at the size it was
 *  made (whichever view that is); then a spot on every other width it's seen at.
 *  A pin made before widths were recorded counts as made in Web view (where.ts
 *  `madeInView`), so the caller passes it with `fw` set to the Web frame width. */
export function needsLookup(anchor: CommentAnchor, fw: number, version: string): "target" | "spot" | null {
  if (anchor.type !== "screen" || anchor.seen || !anchor.fw) return null;
  if (!anchor.target) return "target";
  if (Math.abs(anchor.fw - fw) <= 1) return null;
  const s = anchor.at?.[String(Math.round(fw))];
  return s && s.v === version ? null : "spot";
}

// --- the invisible page ----------------------------------------------------------

/** Long enough for fonts, images and the house entrance animations (which move
 *  boxes by transform) to settle, as the preview capture waits (frame.tsx). */
const SETTLE_MS = 900;
const LOAD_TIMEOUT_MS = 15000;

let queue: Promise<unknown> = Promise.resolve();

/** Boot `src` invisibly at a viewport, hand its window to `use`, tear it down.
 *  One page at a time across the board: each is a whole app. */
export function withPage<T>(src: string, viewport: { w: number; h: number }, use: (win: Window) => T): Promise<T | null> {
  const run = () =>
    new Promise<T | null>((resolve) => {
      const frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${viewport.w}px;height:${viewport.h}px;opacity:0;pointer-events:none;border:0`;
      let done = false;
      const finish = (value: T | null) => {
        if (done) return;
        done = true;
        window.clearTimeout(timeout);
        frame.remove();
        resolve(value);
      };
      const timeout = window.setTimeout(() => finish(null), LOAD_TIMEOUT_MS);
      frame.addEventListener("load", () => {
        window.setTimeout(() => {
          try {
            finish(frame.contentWindow ? use(frame.contentWindow) : null);
          } catch {
            finish(null);
          }
        }, SETTLE_MS);
      });
      frame.src = src;
      document.body.appendChild(frame);
    });
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** Made at another width and not found on this one: the pin waits in the list. */
export function parkedAt(anchor: CommentAnchor, fw: number): boolean {
  return anchor.type === "screen" && !anchor.seen && spotFor(anchor, fw) === null;
}

/** Shown on this width from a look-up rather than where it was made. */
export function foundAt(anchor: CommentAnchor, fw: number): boolean {
  return anchor.type === "screen" && !anchor.seen && madeAtOtherSize(anchor, fw) && spotFor(anchor, fw) !== null;
}
