// Dev mode — the design panel's EDIT MODEL: what a tweak on the canvas becomes in code.
//
// The panel (design.tsx) reads an element the way a design tool does — size, padding, corners, fill,
// stroke, effects, type — and lets the reviewer change the numbers. Each change is previewed
// at once as an inline style on the element inside the frame, and recorded here as ONE edit:
// the source element it lands on (`data-at`, stamped by vite-plugin-source-at.ts), the CSS
// that previewed it, and the Tailwind class delta that will be committed. Edits to the same
// property of the same element collapse into one, so the count the tray shows is the number
// of things that will change in the diff — Lovable's "3 edits", not a keystroke log.
//
// Values stay on the design system (design-system rule 3): a colour is always a `--color-*`
// token, a shadow or blur a named step; only lengths may be arbitrary (`w-[313px]`). The
// scales come from the frame's own `:root` (tokens.ts) over Tailwind v4's defaults, so a
// project step like `rounded-card` or `shadow-standard` is offered beside `rounded-xl`.
//
// Pure functions first (tested in edits.test.ts; `applyClasses` is shared with
// scripts/don-star commit design edits-apply.ts, the half that rewrites the source), the store last.

import { useSyncExternalStore } from "react";
import { docsPagesAbove, fiberOf, hostNodeOf, nearestComposite } from "./inspect";
import { readTokens, normalizeColor } from "./tokens";

// --- scales ------------------------------------------------------------------

export type Step = { name: string; px: number };
export type Named = { name: string; value: string };
export type ColorToken = { name: string; hex: string; family: string };

export type Scales = {
  radius: Step[];
  shadow: Named[];
  insetShadow: Named[];
  blur: Step[];
  text: Step[];
  weight: Named[];
  tracking: Named[];
  leading: Named[];
  colors: ColorToken[];
  families: string[];
};

// Tailwind v4's defaults. A step the page never uses is not on its :root (the theme is
// emitted on demand), and a panel that offered only the steps already in use could never
// move a corner to a size the screen hasn't tried. The live table below overrides these.
const DEFAULT_RADIUS: Step[] = [
  { name: "none", px: 0 }, { name: "xs", px: 2 }, { name: "sm", px: 4 }, { name: "md", px: 6 }, { name: "lg", px: 8 },
  { name: "xl", px: 12 }, { name: "2xl", px: 16 }, { name: "3xl", px: 24 }, { name: "4xl", px: 32 }, { name: "full", px: 9999 },
];
const DEFAULT_SHADOW: Named[] = [
  { name: "2xs", value: "0 1px rgb(0 0 0 / 0.05)" },
  { name: "xs", value: "0 1px 2px 0 rgb(0 0 0 / 0.05)" },
  { name: "sm", value: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)" },
  { name: "md", value: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)" },
  { name: "lg", value: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)" },
  { name: "xl", value: "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)" },
  { name: "2xl", value: "0 25px 50px -12px rgb(0 0 0 / 0.25)" },
];
const DEFAULT_INSET: Named[] = [
  { name: "2xs", value: "inset 0 1px rgb(0 0 0 / 0.05)" },
  { name: "xs", value: "inset 0 1px 1px rgb(0 0 0 / 0.05)" },
  { name: "sm", value: "inset 0 2px 4px rgb(0 0 0 / 0.05)" },
];
const DEFAULT_BLUR: Step[] = [
  { name: "xs", px: 4 }, { name: "sm", px: 8 }, { name: "md", px: 12 }, { name: "lg", px: 16 }, { name: "xl", px: 24 }, { name: "2xl", px: 40 }, { name: "3xl", px: 64 },
];
const DEFAULT_TEXT: Step[] = [
  { name: "xs", px: 12 }, { name: "sm", px: 14 }, { name: "base", px: 16 }, { name: "lg", px: 18 }, { name: "xl", px: 20 },
  { name: "2xl", px: 24 }, { name: "3xl", px: 30 }, { name: "4xl", px: 36 }, { name: "5xl", px: 48 }, { name: "6xl", px: 60 },
];
const DEFAULT_WEIGHT: Named[] = ["thin:100", "extralight:200", "light:300", "normal:400", "medium:500", "semibold:600", "bold:700", "extrabold:800", "black:900"]
  .map((s) => ({ name: s.split(":")[0]!, value: s.split(":")[1]! }));
const DEFAULT_TRACKING: Named[] = [
  { name: "tighter", value: "-0.05em" }, { name: "tight", value: "-0.025em" }, { name: "normal", value: "0em" },
  { name: "wide", value: "0.025em" }, { name: "wider", value: "0.05em" }, { name: "widest", value: "0.1em" },
];
const DEFAULT_LEADING: Named[] = [
  { name: "none", value: "1" }, { name: "tight", value: "1.25" }, { name: "snug", value: "1.375" },
  { name: "normal", value: "1.5" }, { name: "relaxed", value: "1.625" }, { name: "loose", value: "2" },
];

const scaleCache = new WeakMap<Document, Scales>();

/** Every scale the panel can offer, for the page inside this document. */
export function scalesOf(doc: Document): Scales {
  const hit = scaleCache.get(doc);
  if (hit) return hit;
  const tokens = readTokens(doc);
  const steps = (prefix: string, defaults: Step[]): Step[] => {
    const out = new Map(defaults.map((s) => [s.name, s]));
    for (const t of tokens) {
      // `--text-lg--line-height` is a modifier of the step, not a step.
      if (!t.name.startsWith(prefix) || t.name.includes("--", 2)) continue;
      const px = parseFloat(t.px);
      if (Number.isFinite(px)) out.set(t.name.slice(prefix.length), { name: t.name.slice(prefix.length), px: Math.round(px * 100) / 100 });
    }
    return Array.from(out.values()).sort((a, b) => a.px - b.px);
  };
  const named = (prefix: string, defaults: Named[]): Named[] => {
    const out = new Map(defaults.map((s) => [s.name, s]));
    for (const t of tokens) {
      if (!t.name.startsWith(prefix) || t.name.includes("--", 2)) continue;
      out.set(t.name.slice(prefix.length), { name: t.name.slice(prefix.length), value: t.value });
    }
    return Array.from(out.values());
  };
  const colors: ColorToken[] = [];
  for (const t of tokens) {
    if (!t.name.startsWith("--color-") || !t.rgb) continue;
    const name = t.name.slice(8);
    const m = /^(.*?)-(\d+)$/.exec(name);
    colors.push({ name, hex: toHex(t.rgb) ?? t.value, family: m ? m[1]! : "semantic" });
  }
  // The names a class can start with: `gray` for the stepped families, `primary` for an alias.
  const families = Array.from(new Set(colors.map((c) => (c.family === "semantic" ? c.name : c.family))));
  const scales: Scales = {
    radius: steps("--radius-", DEFAULT_RADIUS).filter((s) => !/^(?:sm|md|lg|xl)$/.test(s.name) || s.px > 0),
    shadow: named("--shadow-", DEFAULT_SHADOW),
    insetShadow: named("--inset-shadow-", DEFAULT_INSET),
    blur: steps("--blur-", DEFAULT_BLUR),
    text: steps("--text-", DEFAULT_TEXT),
    weight: named("--font-weight-", DEFAULT_WEIGHT),
    tracking: named("--tracking-", DEFAULT_TRACKING),
    leading: named("--leading-", DEFAULT_LEADING),
    colors,
    families,
  };
  scaleCache.set(doc, scales);
  return scales;
}

function toHex(rgb: string): string | null {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
  if (!m) return null;
  return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
}

/** The token whose colour this is, if any. `rgb(28, 30, 66)` → `midnight-800`. */
export function colorTokenFor(value: string, doc: Document): ColorToken | null {
  const rgb = normalizeColor(value, doc);
  if (!rgb) return null;
  const hex = toHex(rgb);
  const hits = scalesOf(doc).colors.filter((c) => c.hex.toLowerCase() === hex);
  // A palette step over a semantic alias: `bg-gray-100` is what the design files name.
  return hits.find((c) => c.family !== "semantic") ?? hits[0] ?? null;
}

/** The alpha of a computed colour, 0–100. */
export function alphaOf(value: string): number {
  // Only a FOURTH channel is an alpha: `rgba(0, 2, 41, 0.5)` or `rgb(0 2 41 / 50%)`. A plain
  // `rgb(0, 2, 41)` ends in a channel too, and reading 41 as 41% is a wrong number in a
  // panel whose whole value is being right.
  const m = /^rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*([\d.]+%?)\s*\)$/.exec(value) || /\/\s*([\d.]+%?)\s*\)$/.exec(value);
  if (!m) return value === "transparent" ? 0 : 100;
  const a = m[1]!.endsWith("%") ? parseFloat(m[1]!) / 100 : parseFloat(m[1]!);
  return Math.round(a * 100);
}

// --- px → class --------------------------------------------------------------

/** `rounded-xl` for 12, `rounded-card` for 24 where the project names it, else `rounded-[13px]`. */
export function radiusClass(px: number, scales: Scales, corner = ""): string {
  const prefix = corner ? `rounded-${corner}` : "rounded";
  if (px >= 9999) return `${prefix}-full`;
  const hits = scales.radius.filter((s) => s.px === px);
  // The project's own names (card, field, plate) over Tailwind's size ladder.
  const step = hits.find((s) => !/^(?:none|xs|sm|md|lg|xl|\dxl|full)$/.test(s.name)) ?? hits[0];
  if (step) return step.name === "none" ? `${prefix}-none` : `${prefix}-${step.name}`;
  return `${prefix}-[${px}px]`;
}

/** Tailwind v4 spacing is any multiple of 4px (`p-13` = 52px); anything else is arbitrary. */
export function spacingClass(prefix: string, px: number): string {
  if (px === 0) return `${prefix}-0`;
  if (px % 4 === 0) return `${prefix}-${px / 4}`;
  if (px % 2 === 0 && px <= 14) return `${prefix}-${px / 4}`;
  return `${prefix}-[${px}px]`;
}

export type SizeMode = "fixed" | "hug" | "fill";

export function sizeClass(axis: "w" | "h", mode: SizeMode, px: number): string {
  if (mode === "fill") return `${axis}-full`;
  if (mode === "hug") return `${axis}-fit`;
  return spacingClass(axis, px);
}

/** `bg-primary`, `bg-gray-100/50`. */
export function colorClass(prefix: string, token: string, pct = 100): string {
  return pct >= 100 ? `${prefix}-${token}` : `${prefix}-${token}/${Math.max(0, Math.round(pct))}`;
}

export function widthClass(prefix: string, px: number): string {
  // `border` is 1px; 2, 4 and 8 have names; the rest is arbitrary.
  if (px === 1) return prefix;
  if (px === 0) return `${prefix}-0`;
  return [2, 4, 8].includes(px) ? `${prefix}-${px}` : `${prefix}-[${px}px]`;
}

export function stepClass(prefix: string, px: number, scale: Step[]): string {
  const hit = scale.find((s) => s.px === px);
  return hit ? `${prefix}-${hit.name}` : `${prefix}-[${px}px]`;
}

/** Nearest named step at or above a px value — for mapping a free value onto a scale. */
export function nearestStep(px: number, scale: Step[]): Step {
  return scale.find((s) => s.px >= px) ?? scale[scale.length - 1]!;
}

// --- which existing classes an edit replaces --------------------------------

/** The classes an edit to `prop` supersedes on the element. Matched against the DOM class
 *  list, so what's removed is what actually paints — and on an instance (a component's
 *  `className` prop merged by twMerge) the new class wins even when the old one lives in
 *  the component's own file and is not removable from the call site. */
export function removePattern(prop: string, scales: Scales): RegExp {
  const fam = scales.families.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const colorBody = `(?:${fam})(?:-\\d+)?(?:\\/\\d+)?`;
  switch (prop) {
    case "width": return /^w-/;
    case "height": return /^h-/;
    case "padding": return /^p[xytrblse]?-/;
    case "gap": return /^gap(?:-[xy])?-/;
    case "flow": return /^(?:flex|grid|block|inline-flex|inline-block|flex-(?:row|col|wrap|nowrap|row-reverse|col-reverse))$/;
    case "opacity": return /^opacity-/;
    case "radius": return /^rounded(?:-|$)/;
    case "fill": return new RegExp(`^bg-(?:${colorBody}|white|black|transparent|current|inherit)$`);
    case "stroke": return /^(?:border(?:-(?!(?:[trblxyse]|collapse|separate|spacing)(?:-|$)).*)?|ring(?:-(?!offset|inset).*)?|-?outline(?:-.*)?)$/;
    case "shadow": return /^shadow(?:-|$)/;
    case "inner": return /^inset-shadow(?:-|$)/;
    case "blur": return /^blur(?:-|$)/;
    case "backdrop": return /^backdrop-blur(?:-|$)/;
    case "glass": return /^(?:backdrop-blur(?:-.*)?|ring(?:-(?!offset|inset).*)?|inset-shadow(?:-.*)?|bg-white\/\d+)$/;
    case "fontSize": return new RegExp(`^text-(?:${scales.text.map((s) => s.name).join("|")}|\\[\\d[^\\]]*\\])$`);
    case "weight": return /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[)/;
    case "tracking": return /^tracking-/;
    case "leading": return /^leading-/;
    case "textColor": return new RegExp(`^text-(?:${colorBody}|white|black|transparent|current|inherit)$`);
    case "align": return /^text-(?:left|center|right|justify|start|end)$/;
    default: return /$^/;
  }
}

/** `className` with `remove` taken out and `add` appended, order kept, whitespace normalised. */
export function applyClasses(className: string, remove: string[], add: string[]): string {
  const drop = new Set(remove);
  const kept = className.split(/\s+/).filter((c) => c && !drop.has(c));
  for (const c of add) if (!kept.includes(c)) kept.push(c);
  return kept.join(" ");
}

// --- the source an edit lands on ---------------------------------------------

export type Scope = "instance" | "component" | "none";

export type Source = {
  /** Where the edit lands: `pages/Intake.tsx:120:8`. Null when nothing was stamped. */
  at: string | null;
  scope: Scope;
  /** The catalogued design-system component this element is, or sits inside. */
  component: string | null;
  /** The component's root host, when the element is inside one. */
  componentRoot: Element | null;
  /** An INSTANCE edit to an element inside a component: that element's own line (in the
   *  component's file), while `at` is this instance's call site. No className at the call site
   *  reaches it, so the agent decides how this one instance overrides it (a prop, a slot). */
  inner: string | null;
  /** How many elements on this screen are written by the same line. Above 1, "this element
   *  only" is not true: the line is a local component's or a list's, and the edit reaches all. */
  copies: number;
};

/** Which line an edit to this element belongs to, and how far it reaches.
 *
 *  - An element of a design-system component is edited in one of two modes. INSTANCE (the
 *    default, `global` false): the component's root through its call site (`data-at-use`, a
 *    className override that twMerge lets win); an element inside it as an override of this
 *    instance (`inner`). GLOBAL: the element's own line in the component's file, so every
 *    instance changes.
 *  - On the catalog (`/design-system`) an element of a component is always global.
 *  - Any other element is edited through its own line. */
export function sourceOf(el: Element, catalog: boolean, global = false): Source {
  const own = el.getAttribute("data-at");
  const slug = docsPagesAbove(fiberOf(el), 1)[0] ?? null;
  const copies = own ? el.ownerDocument.querySelectorAll(`[data-at="${CSS.escape(own)}"]`).length : 0;
  if (!slug) return { at: own, scope: own ? "instance" : "none", component: null, componentRoot: null, inner: null, copies };

  // The component's root host: walk up to the first composite tagged with the catalog page.
  let root: Element | null = null;
  let use: string | null = null;
  for (let f = fiberOf(el); f; f = f.return) {
    const slugs = docsPagesAbove(f, 1);
    if (slugs[0] === slug && (typeof f.type === "function" || typeof f.type === "object")) {
      root = hostNodeOf(f);
      const prop = f.memoizedProps?.["data-at-use"];
      use = typeof prop === "string" ? prop : null;
      break;
    }
  }
  if (catalog || global) return { at: own, scope: own ? "component" : "none", component: slug, componentRoot: root, inner: null, copies };
  if (root === el) {
    const owner = nearestComposite(el);
    use ??= (owner && typeof owner.props["data-at-use"] === "string" ? (owner.props["data-at-use"] as string) : null) ?? el.getAttribute("data-at-use");
    return { at: use, scope: use ? "instance" : "none", component: slug, componentRoot: root, inner: null, copies };
  }
  return { at: use, scope: use && own ? "instance" : "none", component: slug, componentRoot: root, inner: use ? own : null, copies };
}

// --- the store ---------------------------------------------------------------

export type DesignEdit = {
  /** `${at}|${prop}` (`${at}>${inner}|${prop}` for an override) — one edit per property per source element. */
  id: string;
  at: string;
  scope: "instance" | "component";
  component: string | null;
  /** See Source.inner: set, the edit overrides an element inside this instance of `component`. */
  inner?: string | null;
  /** `<Button> button.tap.inline-flex+9`, for the tray. */
  element: string;
  /** The frame's path + search, so the commit can name the screen. */
  screen: string;
  prop: string;
  label: string;
  from: string;
  to: string;
  /** The inline preview, as applied. */
  css: Record<string, string>;
  remove: string[];
  add: string[];
  at_ms: number;
};

/** `el` is null for a draft restored from storage: its element went with the last page load,
 *  so it can't be previewed, but the class delta is still what gets committed. */
type Live = DesignEdit & { el: Element | null; restore: Record<string, string> };

// The edits are a DRAFT in this browser until they are queued: a reload, a crash or a screen
// change in the middle of a meeting must not lose them. localStorage, not the server — what
// the server holds is the queue (edits-db.ts), and a draft is nobody's but the reviewer's.
const DRAFT_KEY = "rvdev:design-drafts:v1";

function loadDrafts(): Map<string, Live> {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(DRAFT_KEY) ?? "[]") as DesignEdit[];
    return new Map(saved.filter((e) => e && typeof e.id === "string" && typeof e.at === "string").map((e) => [e.id, { ...e, el: null, restore: {} }]));
  } catch {
    return new Map();
  }
}

const edits = loadDrafts();
let version = 0;
let snapshot: DesignEdit[] = Array.from(edits.values()).map(({ el: _el, restore: _r, ...e }) => e);
const listeners = new Set<() => void>();

function emit() {
  version++;
  snapshot = Array.from(edits.values()).map(({ el: _el, restore: _r, ...e }) => e);
  try {
    if (snapshot.length) localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshot));
    else localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* private mode: the draft lives as long as the tab */
  }
  for (const l of listeners) l();
}

export type EditInput = {
  prop: string;
  label: string;
  from: string;
  to: string;
  css: Record<string, string>;
  add: string[];
};

/** Preview `css` on the element and record the edit. A second edit to the same property
 *  keeps the ORIGINAL `from` and restore values; one that lands back on the original is
 *  no edit at all and is dropped. */
export function recordEdit(el: Element, source: Source, screen: string, element: string, input: EditInput): void {
  if (!source.at || (source.scope !== "instance" && source.scope !== "component")) return;
  const id = `${source.at}${source.inner ? `>${source.inner}` : ""}|${input.prop}`;
  const prev = edits.get(id);
  const restore = prev?.restore ?? {};
  const style = (el as HTMLElement).style;
  for (const k of Object.keys(input.css)) if (!(k in restore)) restore[k] = style.getPropertyValue(k);
  for (const [k, v] of Object.entries(input.css)) style.setProperty(k, v);
  const from = prev?.from ?? input.from;
  if (input.to === from) {
    if (prev) {
      for (const [k, v] of Object.entries(restore)) style.setProperty(k, v);
      edits.delete(id);
      emit();
    }
    return;
  }
  const scales = scalesOf(el.ownerDocument);
  const pattern = removePattern(input.prop, scales);
  const remove = Array.from(el.classList).filter((c) => pattern.test(c));
  edits.set(id, {
    id,
    at: source.at,
    scope: source.scope,
    component: source.component,
    inner: source.inner,
    element,
    screen,
    prop: input.prop,
    label: input.label,
    from,
    to: input.to,
    css: { ...(prev?.css ?? {}), ...input.css },
    remove,
    add: input.add,
    at_ms: prev?.at_ms ?? Date.now(),
    el,
    restore,
  });
  emit();
}

// --- live preview: a value on the element that is NOT an edit yet --------------------
//
// Hovering a swatch, scrubbing a number or typing into one shows the value on the element
// at once; only the commit (click, Enter, blur, releasing the scrub) records it. A preview
// remembers the inline values it covered and puts them back, so ending one leaves the
// element exactly as the last COMMITTED state had it.

const previews = new Map<HTMLElement, Record<string, string>>();

/** Show `css` on the element without recording anything. */
export function previewCss(el: Element, css: Record<string, string>): void {
  const h = el as HTMLElement;
  const saved = previews.get(h) ?? {};
  previews.set(h, saved);
  for (const [k, v] of Object.entries(css)) {
    if (!(k in saved)) saved[k] = h.style.getPropertyValue(k);
    h.style.setProperty(k, v);
  }
}

/** Take every preview off. Returns whether there was one. */
export function endPreview(): boolean {
  if (!previews.size) return false;
  for (const [h, saved] of previews) for (const [k, v] of Object.entries(saved)) h.style.setProperty(k, v);
  previews.clear();
  return true;
}

export const isPreviewing = (): boolean => previews.size > 0;

/** Take the preview off the element and forget the edit. */
export function undoEdit(id: string): void {
  const e = edits.get(id);
  if (!e) return;
  const style = (e.el as HTMLElement | null)?.style;
  if (style) for (const [k, v] of Object.entries(e.restore)) style.setProperty(k, v);
  edits.delete(id);
  emit();
}

/** Forget every edit; previews stay on the frame (they're what was just committed). */
export function clearEdits(): void {
  edits.clear();
  emit();
}

/** Edits whose element has left the document (the frame remounted) can no longer be
 *  previewed, but they are still real — the tray keeps them, the class delta is what commits. */
export function useEdits(): DesignEdit[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
    () => snapshot,
  );
}

/** The current value an edit previewed for a property, so the panel shows what it set
 *  rather than re-reading a computed style the preview already changed. */
export function editFor(at: string | null, prop: string): DesignEdit | null {
  return at ? (edits.get(`${at}|${prop}`) ?? null) : null;
}

export function editCount(): number {
  void version;
  return edits.size;
}
