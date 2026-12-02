// Dev mode — the three answers to "what is this made of?"
//
//   JSX   the component tree, read off React's fiber. What a dev rebuilds FROM.
//   HTML  the rendered DOM, indented. What a dev ports when they don't use React.
//   CSS   the rules behind the Tailwind classes on screen, resolved to real
//         declarations. `px-5` means nothing without a Tailwind build; the
//         `padding-inline: 1.25rem` it compiles to means something anywhere.
//
// All three are derived from the live page rather than from source, because
// the consuming developer has no repo (and because the seeded review-board
// states have no source form — they only exist as a rendered page).

import { componentName, fiberOf, type Fiber } from "./inspect";
import { isElement, isInstance } from "./target";

/** Attributes React and our own harness add that mean nothing downstream. */
const NOISE_ATTRS = /^(?:data-reactroot|data-rvdev.*|data-at|data-at-use|aria-owns)$/;

/** Nodes that are not the screen: what the panel itself put in the page (the
 *  color probe), and the review chrome a page floats over itself for
 *  reviewers (`data-review-chrome`: the scenario switcher, the viewer pill, a
 *  state pill). They never appear in anything a dev or an agent copies out. */
export function isInstrument(el: Element): boolean {
  return el.hasAttribute("data-rvdev-probe") || el.id === "rvdev-root" || !!el.closest("[data-review-chrome]");
}

// --- JSX ---------------------------------------------------------------------

export type JsxOptions = {
  /** How deep to descend. Beyond ~6 the output stops being readable and
   *  starts being a memory dump. */
  maxDepth?: number;
  /** Include host elements (`div`, `span`) as well as components. Off gives a
   *  component-only skeleton, which is the better first read of a screen. */
  hosts?: boolean;
  /** The MCP's compact form: no handlers, a `<Link>` and the `<a>` it renders
   *  printed once, an icon as its component alone (its SVG is a separate
   *  call), data props over ~200 characters as `{…}`, one line per element,
   *  one space per level. Same tree, a fraction of the tokens. */
  compact?: boolean;
  /** Filled while writing, for the MCP to slice the text by line. */
  marks?: LineMarks;
};

/** Where things landed in a written JSX or HTML text, by line index. */
export type LineMarks = {
  /** Elements to locate, by id. Each is claimed by the OUTERMOST line that
   *  renders it, so a node's range includes the component wrapping it. */
  ids: Map<Element, string>;
  /** True for an element whose whole subtree paints nothing. */
  hidden: (el: Element) => boolean;
  /** Out: id → [first line, line after the last). */
  ranges: Record<string, [number, number]>;
  /** Out: the outermost hidden subtrees, as [first line, line after the last). */
  hiddenRanges: [number, number][];
};

/** Data props past this many characters print as `{…}` in the compact form. */
const COMPACT_DATA_MAX = 200;
/** Components that render one `<a>` carrying their own props again. */
const LINKS = new Set(["Link", "NavLink"]);

type JsxContext = { maxDepth: number; hosts: boolean; compact: boolean; marks?: LineMarks; inHidden: boolean; claimed: Set<Element> };

/** Reconstructs JSX for the subtree under a DOM node, from the fiber tree.
 *  This is an accurate record of what RENDERED — prop values are the real
 *  runtime ones — not a copy of the source file, so a `.map()` in the source
 *  appears here as its expanded rows. That's the more useful artifact for
 *  someone rebuilding the screen. */
export function elementJsx(el: Element, opts: JsxOptions = {}): string {
  const fiber = fiberOf(el);
  if (!fiber) return "// No React fiber on this node — see the HTML tab.";
  const lines: string[] = [];
  const ctx: JsxContext = {
    maxDepth: opts.maxDepth ?? 6,
    hosts: opts.hosts ?? true,
    compact: opts.compact ?? false,
    marks: opts.marks,
    inHidden: false,
    claimed: new Set(),
  };
  writeFiber(fiber, 0, ctx, lines);
  return lines.join("\n") || "// Nothing rendered under this node.";
}

function writeFiber(f: Fiber, depth: number, ctx: JsxContext, out: string[]): void {
  const pad = (ctx.compact ? " " : "  ").repeat(depth);
  const name = componentName(f.type);

  if (f.tag === 6) {
    const text = fiberText(f);
    if (text) out.push(pad + text);
    return;
  }

  const isHost = typeof f.type === "string";
  if (isHost && isElement(f.stateNode) && isInstrument(f.stateNode)) return;
  const skip = !name || (isHost && !ctx.hosts);

  if (skip) {
    // Fragments, providers and skipped hosts are transparent: render their
    // children at the SAME depth so the indentation still means nesting.
    for (const child of childrenOf(f)) writeFiber(child, depth, ctx, out);
    return;
  }

  // Where this fiber's lines start, for the marks: claimed by the outermost
  // fiber rendering the element, so `<Hero>` and its `<section>` are one range.
  const start = out.length;
  const marks = ctx.marks;
  const leaves = marks ? leavesOf(f) : [];
  // A component that renders only review chrome (the switcher) is chrome too.
  if (leaves.length && leaves.every((l) => isElement(l) && isInstrument(l))) return;
  const sole = leaves.length === 1 && isElement(leaves[0]) ? leaves[0] : null;
  const markId = sole && marks && !ctx.claimed.has(sole) ? marks.ids.get(sole) : undefined;
  if (sole && markId) ctx.claimed.add(sole);
  // Hidden: everything it puts in the page paints nothing, or it puts nothing there.
  const hideHere = !!marks && !ctx.inHidden && leaves.every((l) => isElement(l) && marks.hidden(l));
  if (hideHere) ctx.inHidden = true;

  writeElement(f, name!, isHost, depth, pad, ctx, out);

  if (hideHere) {
    ctx.inHidden = false;
    if (out.length > start) marks!.hiddenRanges.push([start, out.length]);
  }
  if (markId) marks!.ranges[markId] = [start, out.length];
}

function writeElement(f: Fiber, name: string, isHost: boolean, depth: number, pad: string, ctx: JsxContext, out: string[]): void {
  let children = childrenOf(f);
  /** Whose lone string child to print: the anchor's, for a collapsed Link. */
  let textHost: Fiber | null = isHost ? f : null;
  if (ctx.compact) {
    // `<Link to="/x">` renders `<a href="/x">` with the same props again:
    // print the Link, then the anchor's children under it.
    const only = children.length === 1 ? children[0]! : null;
    if (LINKS.has(name) && only && only.type === "a") {
      children = childrenOf(only);
      textHost = only;
    }
    // An icon is its component's name; the SVG it draws is get_icon_svg's.
    else if (name === "svg" || (!isHost && isIconOf(f))) children = [];
  }
  const props = propsText(f.memoizedProps ?? {}, isHost, pad, ctx.compact);

  if (depth >= ctx.maxDepth && children.length) {
    out.push(`${pad}<${name}${props}>…</${name}>`);
    return;
  }

  // A component whose whole body is one string reads better on one line —
  // `<Button>Continue</Button>` is how it's written in source. A host
  // element's lone string has no fiber of its own: React sets it as the
  // element's text, so it is read from there.
  const onlyText = children.length === 1 && children[0]!.tag === 6 ? fiberText(children[0]!) : !children.length && textHost ? directText(textHost) : "";
  if (onlyText) {
    out.push(`${pad}<${name}${props}>${onlyText}</${name}>`);
    return;
  }
  if (!children.length) {
    out.push(`${pad}<${name}${props} />`);
    return;
  }

  out.push(`${pad}<${name}${props}>`);
  for (const child of children) writeFiber(child, depth + 1, ctx, out);
  out.push(`${pad}</${name}>`);
}

/** A text fiber's string, read off the DOM text node it rendered when there
 *  is one: what the page shows NOW (the MCP's snapshot blanks prices in the
 *  page before reading it), not what React last rendered. */
function fiberText(f: Fiber): string {
  const node = f.stateNode as Text | null;
  return String(node && node.nodeType === 3 ? node.nodeValue : (f.memoizedProps ?? "")).trim();
}

/** A host element's string child (`<span>{"Step 1"}</span>`), from the DOM. */
function directText(f: Fiber): string {
  const c = f.memoizedProps?.children;
  if (typeof c !== "string" && typeof c !== "number") return "";
  return isElement(f.stateNode) ? (f.stateNode.textContent ?? "").replace(/\s+/g, " ").trim() : String(c).trim();
}

/** What a fiber puts in the page at its top: the first host element on each
 *  branch, or a text node. Empty when it renders nothing at all. */
export function leavesOf(f: Fiber): (Element | Text)[] {
  if (typeof f.type === "string") return isElement(f.stateNode) ? [f.stateNode] : [];
  if (f.tag === 6) return f.stateNode ? [f.stateNode as Text] : [];
  const out: (Element | Text)[] = [];
  for (const c of childrenOf(f)) out.push(...leavesOf(c));
  return out;
}

/** A component whose only output is one `<svg>`: an icon. */
function isIconOf(f: Fiber): boolean {
  const leaves = leavesOf(f);
  return leaves.length === 1 && isElement(leaves[0]) && leaves[0].tagName.toLowerCase() === "svg";
}

function childrenOf(f: Fiber): Fiber[] {
  const out: Fiber[] = [];
  let c = f.child;
  while (c) {
    out.push(c);
    c = c.sibling;
  }
  return out;
}

/** Serializes props the way they're written in JSX. Children are excluded —
 *  they're rendered as children — and functions collapse to `{fn}`, since the
 *  identity of a handler tells a dev nothing and its source is noise. The
 *  compact form drops handlers outright and never wraps. */
function propsText(props: Record<string, unknown>, isHost: boolean, pad = "", compact = false): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(props)) {
    if (key === "children" || key === "key" || key === "ref") continue;
    if (isHost && NOISE_ATTRS.test(key)) continue;
    if (value === undefined || value === null || value === false) continue;
    if (value === true) {
      parts.push(key);
      continue;
    }
    if (typeof value === "string") {
      parts.push(`${key}="${value.replace(/"/g, "&quot;")}"`);
      continue;
    }
    if (typeof value === "number") {
      parts.push(`${key}={${value}}`);
      continue;
    }
    if (typeof value === "function") {
      if (!compact) parts.push(`${key}={fn}`);
      continue;
    }
    if (isElementLike(value)) {
      const inner = componentName((value as { type?: unknown }).type) ?? "…";
      parts.push(`${key}={<${inner} />}`);
      continue;
    }
    if (compact) {
      const data = compactJson(value);
      if (data) parts.push(`${key}={${data}}`);
      continue;
    }
    parts.push(`${key}={${json(value)}}`);
  }
  if (!parts.length) return "";
  // Long prop lists wrap, the way a formatter would leave them — indented to
  // the element's own depth, or the wrapped props read as a sibling node.
  const oneLine = " " + parts.join(" ");
  if (compact || oneLine.length <= 88) return oneLine;
  const inner = `\n${pad}  `;
  return inner + parts.join(inner) + `\n${pad}`;
}

function isElementLike(v: unknown): boolean {
  return typeof v === "object" && v !== null && "$$typeof" in (v as object);
}

function json(v: unknown): string {
  try {
    const s = JSON.stringify(v, (_k, val) => (typeof val === "function" ? "fn" : val));
    if (!s) return "…";
    return s.length > 160 ? s.slice(0, 157) + "…" : s;
  } catch {
    return "…"; // cyclic (a DOM node, an event) — nothing worth printing
  }
}

/** A data prop for the compact form: handlers inside it dropped, nothing at
 *  all when that leaves it empty, `…` past COMPACT_DATA_MAX. */
function compactJson(v: unknown): string | null {
  try {
    const s = JSON.stringify(v, (_k, val) => (typeof val === "function" || isElementLike(val) ? undefined : val));
    if (!s || s === "{}" || s === "[]") return null;
    return s.length > COMPACT_DATA_MAX ? "…" : s;
  } catch {
    return "…";
  }
}

// --- HTML --------------------------------------------------------------------

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Indented outerHTML. The browser's own serializer emits one unreadable line
 *  for a whole screen, and a dev is going to read this before they paste it. */
export function elementHtml(el: Element, indent = 0, marks?: LineMarks): string {
  const out: string[] = [];
  writeNode(el, indent, out, marks ? { marks, inHidden: false } : null);
  return out.join("\n");
}

function writeNode(node: Node, depth: number, out: string[], track: { marks: LineMarks; inHidden: boolean } | null): void {
  const pad = "  ".repeat(depth);

  if (node.nodeType === 3) {
    const text = node.textContent?.replace(/\s+/g, " ").trim();
    if (text) out.push(pad + text);
    return;
  }
  // nodeType, not instanceof: a node from a framed document is not an
  // instance of THIS realm's Element (target.ts).
  if (!isElement(node)) return;
  if (isInstrument(node)) return;

  const start = out.length;
  const hideHere = !!track && !track.inHidden && track.marks.hidden(node);
  if (hideHere) track!.inHidden = true;
  writeElementNode(node, depth, pad, out, track);
  if (hideHere) {
    track!.inHidden = false;
    track!.marks.hiddenRanges.push([start, out.length]);
  }
  const id = track?.marks.ids.get(node);
  if (id) track!.marks.ranges[id] = [start, out.length];
}

function writeElementNode(node: Element, depth: number, pad: string, out: string[], track: { marks: LineMarks; inHidden: boolean } | null): void {
  const tag = node.tagName.toLowerCase();
  const attrs = Array.from(node.attributes)
    .filter((a) => !NOISE_ATTRS.test(a.name))
    .map((a) => (a.value === "" ? a.name : `${a.name}="${a.value.replace(/"/g, "&quot;")}"`));
  const open = attrs.length ? `<${tag} ${attrs.join(" ")}>` : `<${tag}>`;

  if (VOID_TAGS.has(tag)) {
    out.push(pad + open.replace(/>$/, " />"));
    return;
  }
  // An <svg> is one indivisible thing to whoever is copying it; exploding its
  // paths across forty lines only makes it harder to move.
  if (tag === "svg") {
    out.push(pad + node.outerHTML);
    return;
  }

  const kids = Array.from(node.childNodes).filter((n) => n.nodeType === 1 || (n.textContent?.trim().length ?? 0) > 0);
  if (!kids.length) {
    out.push(`${pad}${open}</${tag}>`);
    return;
  }
  if (kids.length === 1 && kids[0]!.nodeType === 3) {
    out.push(`${pad}${open}${kids[0]!.textContent!.replace(/\s+/g, " ").trim()}</${tag}>`);
    return;
  }
  out.push(pad + open);
  for (const kid of kids) writeNode(kid, depth + 1, out, track);
  out.push(`${pad}</${tag}>`);
}

// --- CSS ---------------------------------------------------------------------

/** Every class name in a subtree, in document order, deduped. */
export function classesIn(root: Element): string[] {
  const seen = new Set<string>();
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (isInstrument(el)) continue;
    for (const c of Array.from(el.classList)) seen.add(c);
  }
  return Array.from(seen).sort();
}

/** The real declarations behind a set of class names, as a stylesheet.
 *
 *  This is the piece that makes the export usable off-stack: it turns the
 *  page's Tailwind utilities back into the CSS they compile to, including the
 *  responsive and state variants (`@media`, `:hover`) that a class list alone
 *  never shows. Custom-property definitions on `:root` come along too, since
 *  the declarations reference them. */
export function cssForClasses(classes: string[], doc: Document): string {
  return cssBlocksFor(classes, doc)
    .map((b) => b.css)
    .join("\n\n");
}

/** The same rules, one block each, with the wanted classes its selector names:
 *  the MCP keeps only the blocks a slice of the page uses. */
export function cssBlocksFor(classes: string[], doc: Document): { classes: string[]; css: string }[] {
  const wanted = new Set(classes);
  const blocks: { classes: string[]; css: string }[] = [];
  const seen = new Set<string>();

  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    walkRules(rules, wanted, seen, blocks, [], doc);
  }
  return blocks;
}

function walkRules(
  rules: CSSRuleList,
  wanted: Set<string>,
  seen: Set<string>,
  out: { classes: string[]; css: string }[],
  context: string[],
  doc: Document,
): void {
  for (const rule of Array.from(rules)) {
    // Realm-safe throughout: see target.ts `isInstance`.
    if (isInstance(rule, "CSSStyleRule", doc)) {
      const styleRule = rule as CSSStyleRule;
      const touched = selectorClasses(styleRule.selectorText, wanted);
      if (!touched.length) continue;
      const key = context.join("|") + "|" + styleRule.selectorText;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ classes: touched, css: wrap(styleRule.cssText, context) });
      continue;
    }
    if (isInstance(rule, "CSSMediaRule", doc)) {
      const media = rule as CSSMediaRule;
      walkRules(media.cssRules, wanted, seen, out, [...context, `@media ${media.conditionText}`], doc);
      continue;
    }
    if (isInstance(rule, "CSSSupportsRule", doc)) {
      const sup = rule as CSSSupportsRule;
      walkRules(sup.cssRules, wanted, seen, out, [...context, `@supports ${sup.conditionText}`], doc);
      continue;
    }
    // @layer and friends are transparent for our purposes — the declarations
    // inside them are what the page paints with.
    if ("cssRules" in rule) walkRules((rule as CSSGroupingRule).cssRules, wanted, seen, out, context, doc);
  }
}

/** The classes in a selector that we care about; any one counts. Deliberately
 *  loose: `.rounded-card:hover` and `.group:hover .text-white` both count,
 *  because both change how the copied markup looks. */
function selectorClasses(selector: string, wanted: Set<string>): string[] {
  const out = new Set<string>();
  for (const match of selector.matchAll(/\.((?:\\.|[\w-])+)/g)) {
    const cls = match[1]!.replace(/\\(.)/g, "$1");
    if (wanted.has(cls)) out.add(cls);
  }
  return [...out];
}

function wrap(css: string, context: string[]): string {
  let out = css;
  for (let i = context.length - 1; i >= 0; i--) {
    out = `${context[i]} {\n  ${out.replace(/\n/g, "\n  ")}\n}`;
  }
  return out;
}

/** The custom properties a stylesheet text references, as a `:root` block —
 *  without it the exported CSS is full of `var(--color-…)` that resolve to
 *  nothing. */
export function rootVarsFor(cssText: string, doc: Document): string {
  const lines = Object.entries(rootVarValues(cssText, doc)).map(([name, value]) => `  ${name}: ${value};`);
  return lines.length ? `:root {\n${lines.sort().join("\n")}\n}` : "";
}

/** Every custom property a stylesheet text references, transitively, with
 *  its value on `:root`. */
export function rootVarValues(cssText: string, doc: Document): Record<string, string> {
  const root = (doc.defaultView ?? window).getComputedStyle(doc.documentElement);
  const out: Record<string, string> = {};
  // Resolving is transitive: a token's value can itself be a var().
  const queue = Array.from(cssText.matchAll(/var\((--[\w-]+)/g), (m) => m[1]!);
  const done = new Set<string>();
  while (queue.length) {
    const name = queue.shift()!;
    if (done.has(name)) continue;
    done.add(name);
    const value = root.getPropertyValue(name).trim();
    if (!value) continue;
    out[name] = value;
    for (const m of value.matchAll(/var\((--[\w-]+)/g)) queue.push(m[1]!);
  }
  return out;
}
