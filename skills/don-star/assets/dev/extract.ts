// Dev mode, headless: one screen as a JSON snapshot for the hosted MCP.
//
// Everything the panel shows (component stack, props, JSX/HTML/CSS, tokens,
// icons, assets), computed ONCE per board frame by the snapshot job
// (scripts/mcp-snapshots.ts, run by scripts/build-shots.ts) and served to a person's coding agent by
// api/mcp.ts. One implementation of "what is this screen made of", two front
// ends: this file only calls the panel's own modules.
//
// Built as a standalone IIFE (vite.extract.config.ts → .mcp-build/extract.js)
// and injected into a page by Playwright. That is why it must stay React-free
// and why every return value is JSON-serializable: it crosses a CDP boundary.
//
// ⚠ READ-ONLY toward the app, with one deliberate exception: `blankPrices()`
// rewrites the page's own text nodes so the screenshot taken after it agrees
// with the code. The page is a throwaway browser context; nothing persists.
//
// History: a local stdio MCP over this same extraction was built and removed
// on 2026-08-13 because it needed the repo. The hosted, per-user
// version came next. Format 2 adds what lets the MCP
// answer in pieces: what is hidden, a section outline with stable ids, and
// where each section and hidden subtree lands in the JSX and HTML, by line.

import { scanAssets, scanIcons, type AssetRow } from "./assets";
import { boxOf, colorsOf, fiberOf, iconOf, nearestComposite, ownerChain, typographyOf, type Fiber } from "./inspect";
import { classesIn, cssBlocksFor, elementHtml, elementJsx, isInstrument, leavesOf, rootVarValues, type LineMarks } from "./markup";
import { isElement, pageTarget } from "./target";
import { tokenLabel, tokensUsedIn } from "./tokens";
import { BLANK_PRICE, blankPriceText, isSplitFigure } from "../mcp/sanitize";

/** The most VISIBLE component instances a snapshot describes. A long list
 *  screen repeats the same row component; past this the rest are the same
 *  facts. Hidden ones (a closed menu, the other breakpoint's nav) have their
 *  own allowance, so they never crowd out what is on screen. */
const MAX_COMPONENTS = 160;
const MAX_HIDDEN_COMPONENTS = 80;
/** A component's stack: itself and this many owners above it. */
const STACK_ANCESTORS = 2;
/** The outline's budget: about 2k tokens. */
const MAX_OUTLINE = 60;
/** A section with more children than this is a list: counted, not expanded. */
const MAX_OUTLINE_KIDS = 12;
/** Sections at least this tall are opened up into their own sections. */
const OUTLINE_OPEN_HEIGHT = 160;
const OUTLINE_MAX_DEPTH = 4;

export type ComponentFact = {
  /** `<Button> button.rounded-full` — how the panel names it. */
  label: string;
  /** Nearest component first, then two owners: `Button → FlowShell → Intake`. */
  components: string[];
  /** The outline section it sits in. */
  node?: string;
  /** Why it paints nothing: `display:none`, `visibility:hidden`, `0×0`. */
  hidden?: string;
  /** Its role, written or implied (`button`, `link`, `heading`). */
  role?: string;
  /** Its full class list, for matching by name. */
  class?: string;
  props: Record<string, string>;
  layout: Record<string, string>;
  type: Record<string, string>;
  colors: { property: string; value: string; token: string | null }[];
  icon: { usage: string; source: string; name: string } | null;
  /** Its OWN text: not what its child components say. */
  text: string;
};

/** One section of the screen, in document order; `parent` makes the tree. */
export type OutlineNode = {
  id: string;
  parent: string | null;
  depth: number;
  /** `<WeightHero> section`, or just the tag. */
  name: string;
  /** Its heading, aria-label, or first words. */
  title?: string;
  /** Page coordinates: x, y, width, height. */
  bounds: [number, number, number, number];
  /** An open sheet or modal: all it says. It covers the page, so nothing else reads it out. */
  text?: string;
  /** A list: how many children it has, not opened up. */
  items?: number;
};

/** Line ranges in one text: each outline node's, and the hidden subtrees'. */
export type Marks = { ranges: Record<string, [number, number]>; hidden: [number, number][] };

export type Snapshot = {
  title: string;
  viewport: { width: number; height: number };
  /** The whole page, of which the screenshot is the first viewport. */
  page: { width: number; height: number };
  /** Compact JSX (JsxOptions.compact). */
  jsx: string;
  /** The JSX as format 1 printed it. */
  jsxFull: string;
  html: string;
  /** The rules behind the classes on screen, one block each, with the
   *  classes it styles; the MCP keeps the blocks a slice uses. */
  cssBlocks: [string[], string][];
  /** The custom properties those rules reference, with their values. */
  cssVars: Record<string, string>;
  outline: OutlineNode[];
  marks: { jsx: Marks; jsxFull: Marks; html: Marks };
  tokens: { name: string; value: string; uses: number }[];
  icons: { usage: string; source: string; name: string; count: number }[];
  /** Icon name → its rendered SVG. */
  iconSvgs: Record<string, string>;
  assets: AssetRow[];
  components: ComponentFact[];
};

/** The element React rendered — `#root` is only the container it mounted
 *  into and carries no fiber. */
function screenRoot(doc: Document): Element {
  const mount = doc.getElementById("root");
  return mount?.firstElementChild ?? mount ?? doc.body;
}

/** NodeFilter.SHOW_TEXT, as a number: the global belongs to one window. */
const SHOW_TEXT = 4;

/** Trimmed to what survives a JSON round-trip and means something on the
 *  other side: functions become "fn", long values are cut. */
function propStrings(props: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(props)) {
    if (k === "children" || k === "key" || k === "ref") continue;
    if (typeof v === "function") out[k] = "fn";
    else if (typeof v === "string") out[k] = v.length > 300 ? `${v.slice(0, 297)}…` : v;
    else if (v === null || v === undefined) continue;
    else if (typeof v === "object") {
      try {
        const s = JSON.stringify(v);
        out[k] = s.length > 300 ? `${s.slice(0, 297)}…` : s;
      } catch {
        out[k] = "{…}";
      }
    } else out[k] = String(v);
  }
  return out;
}

// --- visibility ----------------------------------------------------------------

/** Every element whose whole subtree paints nothing, with the reason. A
 *  0×0 box still counts as painting when a child overflows it, unless it
 *  clips (a collapsed accordion). */
function hiddenSubtrees(root: Element, view: Window): Map<Element, string> {
  const out = new Map<Element, string>();
  const markAll = (el: Element, why: string) => {
    out.set(el, why);
    for (const d of Array.from(el.querySelectorAll("*"))) out.set(d, why);
  };
  const visit = (el: Element): boolean => {
    // Review chrome is not the screen: not hidden, simply not there.
    if (isInstrument(el)) return false;
    const cs = view.getComputedStyle(el);
    if (cs.display === "none") {
      markAll(el, "display:none");
      return false;
    }
    const r = el.getBoundingClientRect();
    const empty = r.width === 0 || r.height === 0;
    if (empty && /hidden|clip/.test(cs.overflowX + cs.overflowY) && el.tagName.toLowerCase() !== "svg") {
      markAll(el, "0×0");
      return false;
    }
    const invisible = cs.visibility === "hidden" || cs.visibility === "collapse";
    let shows = !invisible && !empty;
    if (shows && el.tagName.toLowerCase() === "svg") return true;
    for (const kid of Array.from(el.children)) if (visit(kid)) shows = true;
    if (!shows) out.set(el, invisible ? "visibility:hidden" : "0×0");
    return shows;
  };
  visit(root);
  return out;
}

// --- components -----------------------------------------------------------------

const IMPLICIT_ROLE: Record<string, string> = {
  button: "button",
  nav: "navigation",
  header: "banner",
  footer: "contentinfo",
  main: "main",
  form: "form",
  ul: "list",
  ol: "list",
  li: "listitem",
  img: "img",
  select: "combobox",
  textarea: "textbox",
  dialog: "dialog",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
};

function roleOf(el: Element): string | undefined {
  const written = el.getAttribute("role");
  if (written) return written;
  const tag = el.tagName.toLowerCase();
  if (tag === "a") return el.hasAttribute("href") ? "link" : undefined;
  if (tag === "input") {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    return type === "checkbox" || type === "radio" ? type : type === "submit" || type === "button" ? "button" : "textbox";
  }
  return IMPLICIT_ROLE[tag];
}

/** The text a component instance says itself: its subtree's text, minus what
 *  other component instances inside it say (they have their own rows) and
 *  what is hidden. */
function ownText(el: Element, hidden: Map<Element, string>): string {
  const self = nearestComposite(el)?.fiber;
  const parts: string[] = [];
  const walk = (node: Node) => {
    for (const kid of Array.from(node.childNodes)) {
      if (kid.nodeType === 3) parts.push(kid.nodeValue ?? "");
      else if (isElement(kid) && !hidden.has(kid) && !isInstrument(kid) && kid.tagName.toLowerCase() !== "svg" && nearestComposite(kid)?.fiber === self) walk(kid);
    }
  };
  walk(el);
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function describe(el: Element, ctx: { hidden: Map<Element, string>; nodeOf: (el: Element) => string | undefined }): ComponentFact {
  const t = pageTarget();
  const owner = nearestComposite(el);
  const box = boxOf(el);
  const type = typographyOf(el);
  const icon = el.tagName.toLowerCase() === "svg" || el.querySelectorAll("svg").length === 1 ? iconOf(el) : null;
  const classes = Array.from(el.classList).slice(0, 2).map((c) => `.${c}`).join("");
  const hidden = ctx.hidden.get(el);
  return {
    label: `${owner ? `<${owner.name}> ` : ""}${el.tagName.toLowerCase()}${classes}`,
    components: ownerChain(fiberOf(el), 1 + STACK_ANCESTORS).map((s) => s.name),
    ...(ctx.nodeOf(el) ? { node: ctx.nodeOf(el) } : {}),
    ...(hidden ? { hidden } : {}),
    ...(roleOf(el) ? { role: roleOf(el) } : {}),
    ...(el.getAttribute("class") ? { class: el.getAttribute("class")! } : {}),
    props: owner ? propStrings(owner.props) : {},
    layout: {
      size: `${box.width} × ${box.height}`,
      display: box.display,
      padding: box.padding,
      margin: box.margin,
      border: box.border,
      radius: box.radius,
      gap: box.gap,
    },
    type: {
      font: type.family,
      weight: type.weight,
      size: type.size,
      lineHeight: type.lineHeight,
      letterSpacing: type.letterSpacing,
    },
    colors: colorsOf(el).map((c) => ({ property: c.label, value: c.value, token: tokenLabel(c.value, t.doc) })),
    icon: icon ? { usage: icon.usage, source: icon.source, name: icon.name } : null,
    text: ownText(el, ctx.hidden),
  };
}

/** The first DOM element of each component instance on the screen, in
 *  document order: an element whose owning component differs from its
 *  parent element's. */
function componentRoots(root: Element, hidden: Map<Element, string>): Element[] {
  const seen = new Set<Fiber>();
  const out: Element[] = [];
  let shown = 0;
  let unseen = 0;
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (shown >= MAX_COMPONENTS && unseen >= MAX_HIDDEN_COMPONENTS) break;
    if (isInstrument(el)) continue;
    const owner = nearestComposite(el);
    if (!owner || seen.has(owner.fiber)) continue;
    const parent = el.parentElement ? nearestComposite(el.parentElement) : null;
    if (parent && parent.fiber === owner.fiber) continue;
    seen.add(owner.fiber);
    if (hidden.has(el) ? unseen++ >= MAX_HIDDEN_COMPONENTS : shown++ >= MAX_COMPONENTS) continue;
    out.push(el);
  }
  return out;
}

// --- outline ----------------------------------------------------------------------

const LANDMARK = /^(?:header|nav|main|footer|aside|section|article|form|dialog)$/;
const HEADING = /^h[1-6]$/i;

/** The screen's sections as a tree with stable ids, inside the outline
 *  budget. A section is a block the page stacks: wrappers with one block
 *  inside are looked through, tiny boxes are skipped, and sections open a
 *  level at a time, biggest first. Ids come from the component (or heading,
 *  or tag) so they survive a change elsewhere on the page. */
function outlineOf(root: Element, hidden: Map<Element, string>, view: Window): { nodes: OutlineNode[]; elements: Map<Element, string> } {
  // A heading is its section's title, not a section of its own.
  const blocks = (el: Element): Element[] =>
    Array.from(el.children).filter((k) => {
      if (hidden.has(k) || isInstrument(k) || HEADING.test(k.tagName) || k.getAttribute("role") === "heading") return false;
      const r = k.getBoundingClientRect();
      return r.width >= 24 && r.height >= 16;
    });
  /** Through single-block wrappers: the chain from `el` down to the first
   *  element with zero or several blocks. */
  const chain = (el: Element): Element[] => {
    const out = [el];
    for (let kids = blocks(el); kids.length === 1 && area(kids[0]!) >= 0.6 * area(out[out.length - 1]!); kids = blocks(kids[0]!)) out.push(kids[0]!);
    return out;
  };

  type Draft = { el: Element; inner: Element; parent: Draft | null; depth: number; kids: Element[]; open: boolean };
  const drafts: Draft[] = [];
  const draft = (el: Element, parent: Draft | null, depth: number): Draft => {
    const c = chain(el);
    const inner = c[c.length - 1]!;
    return { el, inner, parent, depth, kids: blocks(inner), open: false };
  };
  const top = draft(root, null, 0);
  let budget = MAX_OUTLINE;
  const queue: Draft[] = [top];
  // Open sections a level at a time, biggest first, until nothing more fits:
  // every shelf before any shelf's cards.
  while (queue.length) {
    queue.sort((a, b) => a.depth - b.depth || area(b.inner) - area(a.inner));
    const d = queue.shift()!;
    if (d !== top && (d.depth >= OUTLINE_MAX_DEPTH || d.inner.getBoundingClientRect().height < OUTLINE_OPEN_HEIGHT)) continue;
    if (d.kids.length < 2 || d.kids.length > budget || (d.kids.length > MAX_OUTLINE_KIDS && !sections(d.kids))) continue;
    d.open = true;
    budget -= d.kids.length;
    for (const k of d.kids) {
      const child = draft(k, d, d.depth + 1);
      drafts.push(child);
      queue.push(child);
    }
  }

  // Document order, parents before children.
  const order = (d: Draft): number[] => {
    const path: number[] = [];
    for (let x: Draft | null = d; x && x.parent; x = x.parent) path.unshift(x.parent.kids.indexOf(x.el));
    return path;
  };
  drafts.sort((a, b) => {
    const pa = order(a);
    const pb = order(b);
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
    return pa.length - pb.length;
  });

  const used = new Map<string, number>();
  const ids = new Map<Draft, string>();
  const elements = new Map<Element, string>();
  const nodes: OutlineNode[] = [];
  for (const d of drafts) {
    const c = chain(d.el);
    const component = c.map((e) => componentAt(e)).find(Boolean);
    const tag = c.map((e) => e.tagName.toLowerCase()).find((t) => LANDMARK.test(t)) ?? d.inner.tagName.toLowerCase();
    // Its own heading: the first one not inside a child section.
    const hs = Array.from(d.el.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")).filter((h) => !hidden.has(h) && !isInstrument(h));
    const h = hs.find((x) => !d.kids.some((k) => k.contains(x))) ?? hs[0];
    const heading = h ? textOf(h) : "";
    const title = heading || clean(d.el.getAttribute("aria-label")) || textOf(d.inner).slice(0, 48);
    // The id: the component when this section is all of it (a WeightBody that
    // renders five sections names none of them), else the heading, else the tag.
    const own = c.map((e) => (soleRootOf(e) ? componentAt(e) : null)).find(Boolean);
    const base = slug(own ?? heading.split(" ").slice(0, 4).join(" ")) || tag;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    ids.set(d, id);
    elements.set(d.el, id);
    const r = d.el.getBoundingClientRect();
    nodes.push({
      id,
      parent: d.parent && d.parent !== top ? ids.get(d.parent)! : null,
      depth: d.depth,
      name: component ? `<${component}> ${tag}` : tag,
      ...(title ? { title: title.slice(0, 80) } : {}),
      bounds: [Math.round(r.x + view.scrollX), Math.round(r.y + view.scrollY), Math.round(r.width), Math.round(r.height)],
      ...(!d.open && d.kids.length > MAX_OUTLINE_KIDS && !sections(d.kids) ? { items: d.kids.length } : {}),
    });
  }
  return { nodes, elements };
}

/** The sheets and modals open right now. Headless UI portals them to the end of <body>, outside
 *  the screen root, so the walks above never reach them; they are often the whole point of a
 *  frame, so each one is read as a section of its own. */
function openDialogs(doc: Document, root: Element): Element[] {
  return Array.from(doc.querySelectorAll("[role=dialog], dialog[open]")).filter((el) => {
    if (root.contains(el) || isInstrument(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

function dialogNodes(dialogs: Element[], taken: string[], view: Window, elements: Map<Element, string>): OutlineNode[] {
  return dialogs.map((el, i) => {
    const heading = el.querySelector("h1,h2,h3,h4,h5,h6,[role=heading]");
    const title = (heading ? textOf(heading) : clean(el.getAttribute("aria-label"))) || textOf(el).slice(0, 48);
    const base = `dialog${i ? `-${i + 1}` : ""}`;
    const id = taken.includes(base) ? `${base}-open` : base;
    elements.set(el, id);
    const r = el.getBoundingClientRect();
    return {
      id,
      parent: null,
      depth: 1,
      name: "dialog",
      ...(title ? { title: title.slice(0, 80) } : {}),
      bounds: [Math.round(r.x + view.scrollX), Math.round(r.y + view.scrollY), Math.round(r.width), Math.round(r.height)] as [number, number, number, number],
      text: textOf(el),
    };
  });
}

/** Page-sized blocks rather than list rows: a long page's sections open up
 *  however many there are; a long list is counted instead. */
const sections = (els: Element[]) => {
  const heights = els.map((e) => e.getBoundingClientRect().height).sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)]! >= OUTLINE_OPEN_HEIGHT;
};
const area = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width * r.height;
};
const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** Text as laid out: blocks apart, hidden text left out. */
const textOf = (el: Element) => clean((el as HTMLElement).innerText ?? el.textContent);
const slug = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

/** The component whose instance STARTS at this element, if one does. */
function componentAt(el: Element): string | null {
  const owner = nearestComposite(el);
  if (!owner) return null;
  const parent = el.parentElement ? nearestComposite(el.parentElement) : null;
  return parent && parent.fiber === owner.fiber ? null : owner.name;
}

/** True when the component instance starting at this element renders it alone. */
function soleRootOf(el: Element): boolean {
  const owner = nearestComposite(el);
  if (!owner) return false;
  const leaves = leavesOf(owner.fiber);
  return leaves.length === 1 && leaves[0] === el;
}

/** The page's full size: the document, or the app's own scroller when the
 *  document itself does not scroll. */
function pageSize(doc: Document, root: Element): { width: number; height: number } {
  let width = doc.documentElement.scrollWidth;
  let height = doc.documentElement.scrollHeight;
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (el.scrollHeight > height && el.scrollHeight > el.clientHeight + 1) {
      height = el.scrollHeight;
      width = Math.max(width, el.scrollWidth);
    }
  }
  return { width, height };
}

export const api = {
  /** Rewrites every price on the page to "$XX" (text and the attributes a
   *  screen reader or tooltip shows). Run BEFORE the screenshot. Returns how
   *  many nodes changed, for the job's log. */
  blankPrices(): number {
    const { doc } = pageTarget();
    let changed = 0;
    const walker = doc.createTreeWalker(doc.body, SHOW_TEXT);
    let prev = "";
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.nodeValue ?? "";
      if (!text.trim()) continue;
      const next = isSplitFigure(prev, text) ? text.replace(/\d[\d,]*(?:\.\d+)?/, BLANK_PRICE.slice(1)) : blankPriceText(text);
      if (next !== text) {
        n.nodeValue = next;
        changed++;
      }
      prev = next;
    }
    for (const el of Array.from(doc.querySelectorAll("[aria-label],[title],[alt],[placeholder],[value]"))) {
      for (const attr of ["aria-label", "title", "alt", "placeholder", "value"]) {
        const v = el.getAttribute(attr);
        if (v && blankPriceText(v) !== v) {
          el.setAttribute(attr, blankPriceText(v));
          changed++;
        }
      }
    }
    return changed;
  },

  /** Takes the review chrome out of the picture: the capture calls this
   *  before its screenshot (the snapshot leaves the chrome out regardless). */
  hideChrome(): number {
    const { doc } = pageTarget();
    const style = doc.createElement("style");
    style.setAttribute("data-rvdev-probe", "");
    style.textContent = "[data-review-chrome]{display:none!important}";
    doc.head.appendChild(style);
    return doc.querySelectorAll("[data-review-chrome]").length;
  },

  snapshot(): Snapshot {
    const t = pageTarget();
    const root = screenRoot(t.doc);
    const hidden = hiddenSubtrees(root, t.win);
    const isHidden = (el: Element) => hidden.has(el);
    const { nodes: pageOutline, elements } = outlineOf(root, hidden, t.win);
    const dialogs = openDialogs(t.doc, root);
    const outline = [...pageOutline, ...dialogNodes(dialogs, pageOutline.map((n) => n.id), t.win, elements)];
    const marks = (): LineMarks => ({ ids: elements, hidden: isHidden, ranges: {}, hiddenRanges: [] });
    const asMarks = (m: LineMarks): Marks => ({ ranges: m.ranges, hidden: m.hiddenRanges });
    const jsxMarks = marks();
    const fullMarks = marks();
    const htmlMarks = marks();
    const jsx = elementJsx(root, { maxDepth: 40, compact: true, marks: jsxMarks });
    const jsxFull = elementJsx(root, { maxDepth: 40, marks: fullMarks });
    const html = elementHtml(root, 0, htmlMarks);
    const icons = scanIcons(root, isInstrument);
    const blocks = cssBlocksFor(classesIn(root), t.doc);
    const roots = [root, ...dialogs].flatMap((el) => componentRoots(el, hidden));
    const nodeOf = (el: Element): string | undefined => {
      for (let e: Element | null = el; e; e = e.parentElement) {
        const id = elements.get(e);
        if (id) return id;
      }
      return undefined;
    };
    return {
      title: t.doc.title,
      viewport: { width: t.win.innerWidth, height: t.win.innerHeight },
      page: pageSize(t.doc, root),
      jsx,
      jsxFull,
      html,
      cssBlocks: blocks.map((b) => [b.classes, b.css]),
      cssVars: rootVarValues(blocks.map((b) => b.css).join("\n"), t.doc),
      outline,
      marks: { jsx: asMarks(jsxMarks), jsxFull: asMarks(fullMarks), html: asMarks(htmlMarks) },
      tokens: tokensUsedIn(root, (el) => isHidden(el) || isInstrument(el)).map((u) => ({ name: u.token.name, value: u.token.value, uses: u.count })),
      icons: icons.map(({ svg: _svg, ...rest }) => rest),
      iconSvgs: Object.fromEntries(icons.map((i) => [i.name, i.svg])),
      assets: scanAssets(root, isInstrument),
      components: roots.map((el) => describe(el, { hidden, nodeOf })),
    };
  },
};

declare global {
  interface Window {
    __rvdev?: typeof api;
  }
}

window.__rvdev = api;
