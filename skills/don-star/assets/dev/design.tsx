// Dev mode — the DESIGN tab: a design tool's Design panel, pointed at a live element.
//
// Section for section it follows a design tool's UI3 right sidebar (the author, 2026-10-13: "research
// exactly how a design tool does this and recreate it"): Layout (flow, W/H as Fixed · Hug · Fill, gap,
// padding, clip), Appearance (opacity, corner radius with independent corners), Fill, Stroke
// (Inside · Outside · Center, weight), Effects (Drop shadow · Inner shadow · Layer blur ·
// Background blur · Glass, each a row with an eye and a minus), Typography. Number fields
// scrub when their label is dragged and step with ↑/↓ (⇧ for 10), the way a design tool's do.
//
// Every change lands twice: as an inline preview on the element inside the frame, and as a
// recorded edit (edits.ts) carrying the Tailwind classes that will replace what the element
// wears today. The reviewer sees the result at once; the commit is a class diff.
//
// Live, the way a design tool is: hovering a swatch or a menu option, scrubbing a label and typing
// a number all show the value on the element as it happens (`Live` below, `previewCss` in
// edits.ts); the click, Enter, blur or scrub release is what records it. Escape, or moving
// off, puts the element back. Two reads of the element keep that honest: `base` is the
// committed state every edit's "from" is written against, `model` is what the fields show.
//
// It renders in the Design island (design-island.tsx), its own tool on the board, not a tab
// of dev mode's panel.
//
// What is NOT a design tool: X/Y are read, not set (a web layout flows; dragging a button to 2468,7281
// is not a change a developer can commit), and the dimensions a stroke or shadow is given are
// the design system's steps, never free numbers (rule 3) — the fields print what a step
// resolves to so the reviewer still reads X · Y · Blur · Spread.

import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { COMPONENTS, DOCS_BASE } from "../review-docs";
import {
  alphaOf,
  colorClass,
  colorTokenFor,
  endPreview,
  isPreviewing,
  previewCss,
  radiusClass,
  recordEdit,
  scalesOf,
  sizeClass,
  sourceOf,
  spacingClass,
  stepClass,
  widthClass,
  type ColorToken,
  type Named,
  type Scales,
  type SizeMode,
  type Source,
  type Step,
} from "./edits";
import { styleOf, type DevTarget } from "./target";

// --- the model: an element read the way a design tool reads a layer -------------------

type Flow = "block" | "row" | "col" | "wrap" | "grid";
type Paint = { token: ColorToken | null; raw: string; alpha: number };
type Effect = {
  kind: "shadow" | "inner" | "blur" | "backdrop" | "glass";
  step: string;
  color: ColorToken | null;
  alpha: number;
  /** Glass only: the white tint, 0–100. */
  tint: number;
  on: boolean;
};

type Model = {
  x: number;
  y: number;
  w: number;
  h: number;
  wMode: SizeMode;
  hMode: SizeMode;
  flow: Flow;
  gap: number;
  pad: [number, number, number, number];
  clip: boolean;
  opacity: number;
  radius: [number, number, number, number];
  fill: (Paint & { gradient: boolean }) | null;
  stroke: { width: number; position: "inside" | "outside" | "center"; paint: Paint } | null;
  text: { family: string; weight: string; size: number; lineHeight: number | null; tracking: number; align: string; paint: Paint } | null;
};

const n = (v: string): number => {
  const f = parseFloat(v);
  return Number.isFinite(f) ? Math.round(f * 100) / 100 : 0;
};
/** `rounded-full` computes to `calc(infinity * 1px)` → 3.4e38px. */
const radiusPx = (v: string): number => (n(v) > 5000 ? 9999 : n(v));
const round = (v: number): number => Math.round(v);

function paintOf(raw: string, doc: Document): Paint {
  return { token: colorTokenFor(raw, doc), raw, alpha: alphaOf(raw) };
}

function readModel(el: Element, doc: Document): Model {
  const cs = styleOf(el);
  const win = doc.defaultView ?? window;
  const rect = el.getBoundingClientRect();
  const cls = Array.from(el.classList);
  const inline = cs.display.startsWith("inline") || /^(?:button|a|span|img|svg|input|select|label)$/i.test(el.tagName);
  const wMode: SizeMode = cls.includes("w-full") ? "fill" : cls.some((c) => c === "w-fit" || c === "w-auto") ? "hug" : cls.some((c) => /^w-/.test(c)) ? "fixed" : inline ? "hug" : "fill";
  const hMode: SizeMode = cls.includes("h-full") ? "fill" : cls.some((c) => c === "h-fit" || c === "h-auto") ? "hug" : cls.some((c) => /^h-/.test(c)) ? "fixed" : "hug";
  const flow: Flow =
    cs.display === "grid" || cs.display === "inline-grid"
      ? "grid"
      : cs.display.includes("flex")
        ? cs.flexWrap === "wrap"
          ? "wrap"
          : cs.flexDirection.startsWith("column")
            ? "col"
            : "row"
        : "block";
  const outlineOn = cs.outlineStyle !== "none" && n(cs.outlineWidth) > 0;
  const borderOn = cs.borderTopStyle !== "none" && n(cs.borderTopWidth) > 0;
  const stroke: Model["stroke"] = outlineOn
    ? { width: n(cs.outlineWidth), position: n(cs.outlineOffset) < 0 ? "center" : "outside", paint: paintOf(cs.outlineColor, doc) }
    : borderOn
      ? { width: n(cs.borderTopWidth), position: "inside", paint: paintOf(cs.borderTopColor, doc) }
      : null;
  const bgAlpha = alphaOf(cs.backgroundColor);
  const gradient = cs.backgroundImage !== "none";
  const hasText =
    Array.from(el.childNodes).some((c) => c.nodeType === 3 && (c.textContent ?? "").trim()) || /^(?:input|textarea)$/i.test(el.tagName);
  return {
    x: round(rect.left + win.scrollX),
    y: round(rect.top + win.scrollY),
    w: round(rect.width),
    h: round(rect.height),
    wMode,
    hMode,
    flow,
    gap: n(cs.rowGap) || n(cs.columnGap),
    pad: [n(cs.paddingTop), n(cs.paddingRight), n(cs.paddingBottom), n(cs.paddingLeft)],
    clip: cs.overflowX !== "visible" || cs.overflowY !== "visible",
    opacity: round(n(cs.opacity) * 100),
    radius: [radiusPx(cs.borderTopLeftRadius), radiusPx(cs.borderTopRightRadius), radiusPx(cs.borderBottomRightRadius), radiusPx(cs.borderBottomLeftRadius)],
    fill: bgAlpha === 0 && !gradient ? null : { ...paintOf(cs.backgroundColor, doc), gradient },
    stroke,
    text: hasText
      ? {
          family: cs.fontFamily.split(",")[0]!.replace(/["']/g, "").trim(),
          weight: cs.fontWeight,
          size: n(cs.fontSize),
          lineHeight: cs.lineHeight === "normal" ? null : n(cs.lineHeight),
          tracking: cs.letterSpacing === "normal" ? 0 : n(cs.letterSpacing),
          align: cs.textAlign === "start" ? "left" : cs.textAlign === "end" ? "right" : cs.textAlign,
          paint: paintOf(cs.color, doc),
        }
      : null,
  };
}

/** The effects an element wears, read off its classes — the only place a step's NAME
 *  survives (a computed box-shadow has forgotten it was `shadow-md`). */
function readEffects(el: Element, scales: Scales): Effect[] {
  const cls = Array.from(el.classList);
  const out: Effect[] = [];
  const colorIn = (prefix: string): { color: ColorToken | null; alpha: number } => {
    for (const c of cls) {
      const m = new RegExp(`^${prefix}-(.+?)(?:/(\\d+))?$`).exec(c);
      if (!m) continue;
      const tok = scales.colors.find((t) => t.name === m[1]);
      if (tok) return { color: tok, alpha: m[2] ? Number(m[2]) : 100 };
    }
    return { color: null, alpha: 100 };
  };
  const step = (prefix: string, names: string[]): string | null => {
    for (const c of cls) {
      const m = new RegExp(`^${prefix}-(.+)$`).exec(c);
      if (m && names.includes(m[1]!)) return m[1]!;
    }
    return null;
  };
  const drop = step("shadow", scales.shadow.map((s) => s.name));
  const inner = step("inset-shadow", scales.insetShadow.map((s) => s.name));
  const blur = step("blur", scales.blur.map((s) => s.name));
  const backdrop = step("backdrop-blur", scales.blur.map((s) => s.name));
  const tint = cls.find((c) => /^bg-white\/\d+$/.test(c));
  if (backdrop && tint && inner) {
    out.push({ kind: "glass", step: backdrop, color: null, alpha: 100, tint: Number(tint.split("/")[1]), on: true });
  } else {
    if (drop) out.push({ kind: "shadow", step: drop, ...colorIn("shadow"), tint: 0, on: true });
    else if (styleOf(el).boxShadow !== "none" && !cls.some((c) => /^(?:shadow|inset-shadow|outline|ring)/.test(c))) {
      out.push({ kind: "shadow", step: "", color: null, alpha: 100, tint: 0, on: true });
    }
    if (inner) out.push({ kind: "inner", step: inner, ...colorIn("inset-shadow"), tint: 0, on: true });
    if (backdrop) out.push({ kind: "backdrop", step: backdrop, color: null, alpha: 100, tint: 0, on: true });
  }
  if (blur) out.push({ kind: "blur", step: blur, color: null, alpha: 100, tint: 0, on: true });
  return out;
}

// --- colour helpers ------------------------------------------------------------

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex);
  if (!m) return hex;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => parseInt(h!, 16));
  return alpha >= 100 ? hex : `rgb(${r} ${g} ${b} / ${alpha / 100})`;
}

/** A step's shadow with its default black swapped for a token, the way `shadow-<color>` does. */
function shadowValue(step: Named | undefined, color: ColorToken | null, alpha: number): string {
  if (!step) return "";
  if (!color) return step.value;
  return step.value.replace(/rgba?\([^)]*\)/g, hexToRgba(color.hex, alpha));
}

function boxShadowFor(effects: Effect[], scales: Scales): string {
  const parts: string[] = [];
  for (const e of effects) {
    if (!e.on) continue;
    if (e.kind === "inner") parts.push(shadowValue(scales.insetShadow.find((s) => s.name === e.step), e.color, e.alpha));
    if (e.kind === "glass") parts.push("inset 0 1px 1px rgb(255 255 255 / 0.5)");
  }
  for (const e of effects) {
    if (e.on && e.kind === "shadow" && e.step) parts.push(shadowValue(scales.shadow.find((s) => s.name === e.step), e.color, e.alpha));
  }
  return parts.filter(Boolean).join(", ") || "none";
}

// --- live preview ----------------------------------------------------------------

/** `preview(fn)` runs a setter so it only SHOWS its value; `cancel()` takes it off. Every
 *  control reaches the element through one of these or through its plain commit. */
type LiveApi = { preview: (fn: () => void) => void; cancel: () => void };
const Live = createContext<LiveApi>({ preview: () => {}, cancel: () => {} });

// --- the panel -------------------------------------------------------------------

export function DesignPanel({
  t,
  el,
  label,
  global,
  onGlobal,
}: {
  t: DevTarget;
  el: Element;
  /** The island's name for the element, carried into each edit for the tray. */
  label: string;
  /** Edit the design-system component for everyone, not this instance. The island owns it,
   *  so the canvas outline and this panel agree, and it resets to instance on a new pick. */
  global: boolean;
  onGlobal: (global: boolean) => void;
}) {
  const doc = t.doc;
  const scales = useMemo(() => scalesOf(doc), [doc]);
  const catalog = doc.location.pathname.startsWith(DOCS_BASE);
  const screen = doc.location.pathname + doc.location.search;
  const source = useMemo(() => sourceOf(el, catalog, global), [el, catalog, global]);
  // `base` moves on commits (and on outside reflows); `view` on every preview frame too.
  const [baseEpoch, setBaseEpoch] = useState(0);
  const [viewEpoch, setViewEpoch] = useState(0);
  const base = useMemo(() => {
    void baseEpoch;
    return readModel(el, doc);
  }, [el, doc, baseEpoch]);
  const model = useMemo(() => {
    void viewEpoch;
    return isPreviewing() ? readModel(el, doc) : base;
  }, [el, doc, viewEpoch, base]);
  const [effects, setEffects] = useState<Effect[]>(() => readEffects(el, scales));
  const [corners, setCorners] = useState(false);
  const [sides, setSides] = useState(false);
  useEffect(() => {
    setEffects(readEffects(el, scales));
    setCorners(new Set(readModel(el, doc).radius).size > 1);
    setSides(false);
    // A preview never outlives the element it was shown on.
    return () => void endPreview();
  }, [el, scales, doc]);
  // The element's box can change under us (a frame reflows, fonts land). Outside a preview
  // that is the committed state moving; inside one it is the preview itself.
  useEffect(() => {
    const ro = new ResizeObserver(() => (isPreviewing() ? setViewEpoch((e) => e + 1) : setBaseEpoch((e) => e + 1)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);

  const previewing = useRef(false);
  const live = useMemo<LiveApi>(
    () => ({
      preview: (fn) => {
        endPreview();
        previewing.current = true;
        try {
          fn();
        } finally {
          previewing.current = false;
        }
        setViewEpoch((e) => e + 1);
      },
      cancel: () => {
        if (endPreview()) setViewEpoch((e) => e + 1);
      },
    }),
    [],
  );

  const editable = source.scope === "instance" || source.scope === "component";
  const componentName = source.component ? (COMPONENTS.find((c) => c.slug === source.component)?.name ?? source.component) : null;

  const set = (prop: string, title: string, from: string, to: string, css: Record<string, string>, add: string[]) => {
    if (previewing.current) return previewCss(el, css);
    endPreview();
    recordEdit(el, source, screen, label, { prop, label: title, from, to, css, add });
    setBaseEpoch((e) => e + 1);
  };

  // --- layout -----------------------------------------------------------------
  const setSize = (axis: "w" | "h", mode: SizeMode, px: number) => {
    const cur = axis === "w" ? base.w : base.h;
    const curMode = axis === "w" ? base.wMode : base.hMode;
    const css = mode === "fill" ? "100%" : mode === "hug" ? "fit-content" : `${px}px`;
    set(
      axis === "w" ? "width" : "height",
      axis === "w" ? "Width" : "Height",
      `${curMode === "fixed" ? `${cur}` : curMode}`,
      `${mode === "fixed" ? `${px}` : mode}`,
      { [axis === "w" ? "width" : "height"]: css },
      [sizeClass(axis, mode, px)],
    );
  };
  const setPad = (next: [number, number, number, number]) => {
    const [tp, r, b, l] = next;
    const add =
      tp === r && r === b && b === l
        ? [spacingClass("p", tp)]
        : tp === b && l === r
          ? [spacingClass("px", l), spacingClass("py", tp)]
          : [spacingClass("pt", tp), spacingClass("pr", r), spacingClass("pb", b), spacingClass("pl", l)];
    set("padding", "Padding", base.pad.join(" "), next.join(" "), { "padding-top": `${tp}px`, "padding-right": `${r}px`, "padding-bottom": `${b}px`, "padding-left": `${l}px` }, add);
  };
  const setFlow = (flow: Flow) => {
    const css: Record<string, string> =
      flow === "grid"
        ? { display: "grid" }
        : flow === "block"
          ? { display: "block", "flex-direction": "", "flex-wrap": "" }
          : { display: "flex", "flex-direction": flow === "col" ? "column" : "row", "flex-wrap": flow === "wrap" ? "wrap" : "nowrap" };
    const add = flow === "grid" ? ["grid"] : flow === "block" ? ["block"] : flow === "col" ? ["flex", "flex-col"] : flow === "wrap" ? ["flex", "flex-wrap"] : ["flex", "flex-row"];
    set("flow", "Flow", base.flow, flow, css, add);
  };

  // --- appearance ---------------------------------------------------------------
  const setRadius = (next: [number, number, number, number]) => {
    const [tl, tr, br, bl] = next;
    const same = tl === tr && tr === br && br === bl;
    const add = same ? [radiusClass(tl, scales)] : [radiusClass(tl, scales, "tl"), radiusClass(tr, scales, "tr"), radiusClass(br, scales, "br"), radiusClass(bl, scales, "bl")];
    const v = (p: number) => (p >= 9999 ? "9999px" : `${p}px`);
    const say = (list: number[]) => (new Set(list).size === 1 ? fmt(list[0]!) : list.map(fmt).join(" "));
    set("radius", "Corner radius", say(base.radius), say(next), { "border-radius": `${v(tl)} ${v(tr)} ${v(br)} ${v(bl)}` }, add);
  };

  // --- paint ---------------------------------------------------------------------
  const setFill = (token: ColorToken | null, alpha: number) => {
    const from = base.fill ? paintLabel(base.fill) : "none";
    if (!token) return set("fill", "Fill", from, "none", { "background-color": "transparent", "background-image": "none" }, ["bg-transparent"]);
    set("fill", "Fill", from, paintLabel({ token, raw: token.hex, alpha }), { "background-color": hexToRgba(token.hex, alpha), "background-image": "none" }, [colorClass("bg", token.name, alpha)]);
  };
  const setStroke = (next: Model["stroke"]) => {
    const from = base.stroke ? strokeLabel(base.stroke) : "none";
    if (!next) {
      return set("stroke", "Stroke", from, "none", { border: "0", outline: "none", "outline-offset": "" }, base.stroke?.position === "inside" ? ["border-0"] : ["outline-none"]);
    }
    const color = next.paint.token ? hexToRgba(next.paint.token.hex, next.paint.alpha) : next.paint.raw;
    const tokenClass = (prefix: string) => (next.paint.token ? [colorClass(prefix, next.paint.token.name, next.paint.alpha)] : []);
    if (next.position === "inside") {
      set("stroke", "Stroke", from, strokeLabel(next), { border: `${next.width}px solid ${color}`, outline: "none", "outline-offset": "" }, [widthClass("border", next.width), ...tokenClass("border")]);
    } else {
      const offset = next.position === "center" ? -next.width / 2 : 0;
      set(
        "stroke",
        "Stroke",
        from,
        strokeLabel(next),
        { border: base.stroke?.position === "inside" ? "0" : "", outline: `${next.width}px solid ${color}`, "outline-offset": `${offset}px` },
        [
          ...(base.stroke?.position === "inside" ? ["border-0"] : []),
          next.width === 1 ? "outline-1" : widthClass("outline", next.width),
          ...tokenClass("outline"),
          ...(offset ? [`-outline-offset-[${Math.abs(offset)}px]`] : []),
        ],
      );
    }
  };

  // --- effects --------------------------------------------------------------------
  const commitEffects = (next: Effect[], changed: Effect["kind"], before: Effect[]) => {
    // A preview shows the list; only a commit makes it the list.
    if (!previewing.current) setEffects(next);
    const title = { shadow: "Drop shadow", inner: "Inner shadow", blur: "Layer blur", backdrop: "Background blur", glass: "Glass" }[changed];
    const describe = (list: Effect[]) =>
      list
        .filter((e) => e.kind === changed && e.on)
        .map((e) => (e.kind === "glass" ? `${e.step} · ${e.tint}%` : e.color ? `${e.step} ${e.color.name}${e.alpha < 100 ? `/${e.alpha}` : ""}` : e.step || "custom"))
        .join(", ") || "none";
    const on = next.filter((e) => e.on);
    const css: Record<string, string> = {};
    const add: string[] = [];
    if (changed === "shadow" || changed === "inner" || changed === "glass") css["box-shadow"] = boxShadowFor(next, scales);
    if (changed === "blur") {
      const b = on.find((e) => e.kind === "blur");
      css.filter = b ? `blur(${scales.blur.find((s) => s.name === b.step)?.px ?? 0}px)` : "none";
      if (b) add.push(`blur-${b.step}`);
    }
    if (changed === "backdrop" || changed === "glass") {
      const b = on.find((e) => e.kind === "backdrop" || e.kind === "glass");
      const px = b ? (scales.blur.find((s) => s.name === b.step)?.px ?? 0) : 0;
      css["backdrop-filter"] = b ? `blur(${px}px)` : "none";
      css["-webkit-backdrop-filter"] = css["backdrop-filter"]!;
      if (b) add.push(`backdrop-blur-${b.step}`);
    }
    if (changed === "glass") {
      const g = on.find((e) => e.kind === "glass");
      css["background-color"] = g ? `rgb(255 255 255 / ${g.tint / 100})` : "";
      if (g) add.push(`bg-white/${g.tint}`, "inset-shadow-xs", "inset-shadow-white/50");
    }
    if (changed === "shadow") for (const e of on) if (e.kind === "shadow" && e.step) add.push(`shadow-${e.step}`, ...(e.color ? [colorClass("shadow", e.color.name, e.alpha)] : []));
    if (changed === "inner") for (const e of on) if (e.kind === "inner") add.push(`inset-shadow-${e.step}`, ...(e.color ? [colorClass("inset-shadow", e.color.name, e.alpha)] : []));
    set(changed, title, describe(before), describe(next), css, add);
  };
  const addEffect = () => {
    const kind: Effect["kind"] = effects.some((e) => e.kind === "shadow") ? "inner" : "shadow";
    const next = [...effects, { kind, step: kind === "shadow" ? "md" : "sm", color: null, alpha: 100, tint: 0, on: true } as Effect];
    commitEffects(next, kind, effects);
  };
  const updateEffect = (i: number, patch: Partial<Effect>) => {
    const before = effects;
    const cur = effects[i]!;
    const kind = patch.kind ?? cur.kind;
    const step = patch.kind && patch.kind !== cur.kind ? defaultStep(patch.kind) : (patch.step ?? cur.step);
    const next = effects.map((e, j) => (j === i ? { ...e, ...patch, kind, step } : e));
    // A kind change clears the old kind's paint before the new one lands.
    if (patch.kind && patch.kind !== cur.kind) commitEffects(next.filter((_, j) => j !== i), cur.kind, before);
    commitEffects(next, kind, before);
  };
  const removeEffect = (i: number) => {
    const cur = effects[i]!;
    commitEffects(effects.filter((_, j) => j !== i), cur.kind, effects);
  };

  // --- type ------------------------------------------------------------------------
  const tx = model.text;
  const btx = base.text;

  return (
    <Live.Provider value={live}>
      <div className={editable ? "rvdev-design" : "rvdev-design is-readonly"} inert={!editable}>
        <ScopeLine source={source} name={componentName} catalog={catalog} global={global} onGlobal={onGlobal} />

        <Section title="Layout">
          <Row>
            <Seg
              label="Flow"
              value={model.flow}
              options={[
                { v: "col", title: "Vertical", icon: <FlowGlyph kind="col" /> },
                { v: "row", title: "Horizontal", icon: <FlowGlyph kind="row" /> },
                { v: "wrap", title: "Wrap", icon: <FlowGlyph kind="wrap" /> },
                { v: "grid", title: "Grid", icon: <FlowGlyph kind="grid" /> },
              ]}
              onChange={(v) => setFlow(v as Flow)}
            />
          </Row>
          <Row>
            <SizeField axis="W" mode={model.wMode} value={model.w} onChange={(mode, px) => setSize("w", mode, px)} />
            <SizeField axis="H" mode={model.hMode} value={model.h} onChange={(mode, px) => setSize("h", mode, px)} />
          </Row>
          {model.flow !== "block" && (
            <Row>
              <Num icon={<GapGlyph />} title="Gap" value={model.gap} min={0} onChange={(v) => set("gap", "Gap", `${base.gap}`, `${v}`, { gap: `${v}px` }, [spacingClass("gap", v)])} />
              <span className="rvdev-field-spacer" />
            </Row>
          )}
          <Row>
            {sides ? (
              <div className="rvdev-pad-grid">
                <Num icon={<PadGlyph side="t" />} title="Top padding" value={model.pad[0]} min={0} onChange={(v) => setPad([v, base.pad[1], base.pad[2], base.pad[3]])} />
                <Num icon={<PadGlyph side="r" />} title="Right padding" value={model.pad[1]} min={0} onChange={(v) => setPad([base.pad[0], v, base.pad[2], base.pad[3]])} />
                <Num icon={<PadGlyph side="b" />} title="Bottom padding" value={model.pad[2]} min={0} onChange={(v) => setPad([base.pad[0], base.pad[1], v, base.pad[3]])} />
                <Num icon={<PadGlyph side="l" />} title="Left padding" value={model.pad[3]} min={0} onChange={(v) => setPad([base.pad[0], base.pad[1], base.pad[2], v])} />
              </div>
            ) : (
              <>
                <Num icon={<PadGlyph side="x" />} title="Horizontal padding" value={model.pad[3]} min={0} onChange={(v) => setPad([base.pad[0], v, base.pad[2], v])} />
                <Num icon={<PadGlyph side="y" />} title="Vertical padding" value={model.pad[0]} min={0} onChange={(v) => setPad([v, base.pad[1], v, base.pad[3]])} />
              </>
            )}
            <IconToggle on={sides} title="Individual padding" onClick={() => setSides((s) => !s)}>
              <SidesGlyph />
            </IconToggle>
          </Row>
          <Check
            on={model.clip}
            label="Clip content"
            onChange={(on) => set("clip", "Clip content", base.clip ? "clip" : "visible", on ? "clip" : "visible", { overflow: on ? "hidden" : "visible" }, [on ? "overflow-hidden" : "overflow-visible"])}
          />
        </Section>

        <Section title="Appearance">
          <Row>
            <Num icon={<OpacityGlyph />} title="Opacity" value={model.opacity} unit="%" min={0} max={100} onChange={(v) => set("opacity", "Opacity", `${base.opacity}%`, `${v}%`, { opacity: `${v / 100}` }, [`opacity-${v}`])} />
            {corners ? (
              <span className="rvdev-field-spacer" />
            ) : (
              <Num icon={<RadiusGlyph />} title="Corner radius" value={model.radius[0]} min={0} onChange={(v) => setRadius([v, v, v, v])} />
            )}
            <IconToggle on={corners} title="Independent corners" onClick={() => setCorners((c) => !c)}>
              <CornersGlyph />
            </IconToggle>
          </Row>
          {corners && (
            <Row>
              <div className="rvdev-pad-grid">
                {(["TL", "TR", "BR", "BL"] as const).map((c, i) => (
                  <Num
                    key={c}
                    icon={<CornerGlyph at={c} />}
                    title={`${c} radius`}
                    value={model.radius[i]!}
                    min={0}
                    onChange={(v) => setRadius(base.radius.map((r, j) => (j === i ? v : r)) as [number, number, number, number])}
                  />
                ))}
              </div>
              <span className="rvdev-dtoggle-spacer" />
            </Row>
          )}
        </Section>

        <Section title="Fill" action={!model.fill && <AddButton title="Add fill" onClick={() => setFill(scales.colors.find((c) => c.name === "white") ?? scales.colors[0]!, 100)} />}>
          {model.fill ? (
            <PaintRow
              paint={model.fill}
              scales={scales}
              label={model.fill.gradient && !model.fill.token ? "Gradient" : undefined}
              onChange={(tok, a) => setFill(tok, a)}
              onRemove={() => setFill(null, 0)}
            />
          ) : (
            <Empty>No fill</Empty>
          )}
        </Section>

        <Section
          title="Stroke"
          action={!model.stroke && <AddButton title="Add stroke" onClick={() => setStroke({ width: 1, position: "inside", paint: { token: scales.colors.find((c) => c.name === "gray-300") ?? scales.colors[0]!, raw: "", alpha: 100 } })} />}
        >
          {model.stroke && base.stroke ? (
            <>
              <PaintRow
                paint={model.stroke.paint}
                scales={scales}
                onChange={(tok, a) => setStroke({ ...base.stroke!, paint: { token: tok, raw: tok?.hex ?? "", alpha: a } })}
                onRemove={() => setStroke(null)}
              />
              <Row>
                <Menu
                  label="Stroke position"
                  value={model.stroke.position}
                  options={[
                    { v: "inside", label: "Inside" },
                    { v: "outside", label: "Outside" },
                    { v: "center", label: "Center" },
                  ]}
                  onChange={(v) => setStroke({ ...base.stroke!, position: v as "inside" | "outside" | "center" })}
                />
                <Num icon={<WeightGlyph />} title="Stroke weight" value={model.stroke.width} min={0} onChange={(v) => (v === 0 ? setStroke(null) : setStroke({ ...base.stroke!, width: v }))} />
                <span className="rvdev-dtoggle-spacer" />
              </Row>
            </>
          ) : (
            <Empty>No stroke</Empty>
          )}
        </Section>

        <Section title="Effects" action={<AddButton title="Add effect" onClick={addEffect} />}>
          {effects.length ? (
            effects.map((e, i) => <EffectRow key={`${e.kind}-${i}`} effect={e} scales={scales} onChange={(patch) => updateEffect(i, patch)} onRemove={() => removeEffect(i)} />)
          ) : (
            <Empty>No effects</Empty>
          )}
        </Section>

        {tx && btx && (
          <Section title="Typography">
            <div className="rvdev-type-family" title={tx.family}>
              {tx.family}
            </div>
            <Row>
              <Menu
                label="Font weight"
                value={scales.weight.find((w) => w.value === tx.weight)?.name ?? tx.weight}
                options={[
                  ...(scales.weight.some((w) => w.value === tx.weight) ? [] : [{ v: tx.weight, label: tx.weight }]),
                  ...scales.weight.map((w) => ({ v: w.name, label: w.name[0]!.toUpperCase() + w.name.slice(1), detail: w.value, weight: w.value })),
                ]}
                onChange={(name) => {
                  const w = scales.weight.find((x) => x.name === name);
                  if (w) set("weight", "Weight", weightName(btx.weight, scales), w.name, { "font-weight": w.value }, [`font-${w.name}`]);
                }}
              />
              <Num
                icon={<SizeGlyph />}
                title="Font size"
                value={tx.size}
                min={1}
                onChange={(v) => {
                  const step = scales.text.find((s) => s.px === v);
                  const lh = step ? lineHeightOf(step, doc) : null;
                  set("fontSize", "Font size", `${btx.size}`, `${v}`, { "font-size": `${v}px`, ...(lh ? { "line-height": lh } : {}) }, [stepClass("text", v, scales.text)]);
                }}
              />
            </Row>
            <Row>
              <Num
                icon={<LeadingGlyph />}
                title="Line height"
                value={tx.lineHeight ?? Math.round(tx.size * 1.2)}
                min={1}
                onChange={(v) => {
                  const named = scales.leading.find((l) => Math.round(Number(l.value) * btx.size) === v);
                  set("leading", "Line height", `${btx.lineHeight ?? "auto"}`, `${v}`, { "line-height": `${v}px` }, [named ? `leading-${named.name}` : `leading-[${v}px]`]);
                }}
              />
              <Num
                icon={<TrackingGlyph />}
                title="Letter spacing"
                value={tx.tracking}
                step={0.5}
                onChange={(v) => {
                  const em = Math.round((v / btx.size) * 1000) / 1000;
                  const named = scales.tracking.find((l) => Math.abs(parseFloat(l.value) - em) < 0.003);
                  set("tracking", "Letter spacing", `${btx.tracking}`, `${v}`, { "letter-spacing": `${v}px` }, [named ? `tracking-${named.name}` : `tracking-[${v}px]`]);
                }}
              />
            </Row>
            <Row>
              <Seg
                label="Align"
                value={tx.align}
                options={(["left", "center", "right", "justify"] as const).map((a) => ({ v: a, title: `Align ${a}`, icon: <AlignGlyph kind={a} /> }))}
                onChange={(v) => set("align", "Text align", btx.align, v, { "text-align": v }, [`text-${v}`])}
              />
            </Row>
            <PaintRow
              paint={tx.paint}
              scales={scales}
              onChange={(tok, a) => tok && set("textColor", "Text color", paintLabel(btx.paint), paintLabel({ token: tok, raw: tok.hex, alpha: a }), { color: hexToRgba(tok.hex, a) }, [colorClass("text", tok.name, a)])}
            />
          </Section>
        )}
      </div>
    </Live.Provider>
  );
}


/** `rounded-full` is 9999 in the model; a human reads it as ∞. */
const fmt = (px: number): string => (px >= 9999 ? "∞" : `${px}`);

function defaultStep(kind: Effect["kind"]): string {
  return kind === "shadow" ? "md" : kind === "inner" ? "sm" : "md";
}

function lineHeightOf(step: Step, doc: Document): string | null {
  const v = (doc.defaultView ?? window).getComputedStyle(doc.documentElement).getPropertyValue(`--text-${step.name}--line-height`).trim();
  return v || null;
}

function weightName(value: string, scales: Scales): string {
  return scales.weight.find((w) => w.value === value)?.name ?? value;
}

function paintLabel(p: Paint): string {
  const name = p.token ? p.token.name : p.raw;
  return p.alpha < 100 ? `${name} ${p.alpha}%` : name;
}

function strokeLabel(s: NonNullable<Model["stroke"]>): string {
  return `${s.width}px ${s.position} ${paintLabel(s.paint)}`;
}

// --- the scope line -------------------------------------------------------------

/** What the reviewer MUST know before touching a field: how far an edit reaches. One line,
 *  in the colour the selection wears in the frame: one element, named the same way twice.
 *
 *  An element of a design-system component gets a switch instead of a pill: Instance (the
 *  default, this one only) or Global (every instance, everywhere). Turning Global on says so
 *  in a callout before any field is touched, and the line stays purple while it is on. */
function ScopeLine({ source, name, catalog, global, onGlobal }: { source: Source; name: string | null; catalog: boolean; global: boolean; onGlobal: (g: boolean) => void }) {
  const [tip, setTip] = useState(false);
  const kind = source.scope;
  const file = (source.inner ?? source.at)?.split("/").pop() ?? null;
  const shared = !source.component && kind === "instance" && source.copies > 1;
  const tone = source.component ? "component" : shared ? "shared" : kind;
  const pick = (g: boolean) => {
    setTip(g);
    onGlobal(g);
  };
  return (
    <>
      <div className={`rvdev-scope is-${tone}`}>
        {source.component && !catalog ? (
          <div className="rvdev-scope-switch" role="radiogroup" aria-label={`Edit this ${name} or every ${name}`}>
            <button type="button" role="radio" aria-checked={!global} className={global ? "" : "is-on"} onClick={() => pick(false)} title={`Change this ${name} only`}>
              <InstanceGlyph />
              Instance
            </button>
            <button type="button" role="radio" aria-checked={global} className={global ? "is-on" : ""} onClick={() => !global && pick(true)} title={`Change every ${name} in the app`}>
              <ComponentGlyph />
              Global
            </button>
          </div>
        ) : (
          <span className="rvdev-scope-pill" title={shared ? `${source.copies} elements on this screen are written by this one line (a repeated component or a list). An edit changes all of them.` : undefined}>
            {kind === "component" ? <ComponentGlyph /> : <InstanceGlyph />}
            {kind === "component" ? `Every ${name}` : shared ? `All ${source.copies} like this` : kind === "instance" ? "This element only" : "Read only"}
          </span>
        )}
        {file ? (
          <span className="rvdev-scope-at" title={source.inner ?? source.at!}>
            {file}
          </span>
        ) : kind === "none" ? (
          <span className="rvdev-scope-at">No source file this build can edit</span>
        ) : null}
      </div>
      {tip && global && (
        <div className="rvdev-scope-tip" role="status">
          <p>
            <b>Global edit.</b> What you change here applies to every {name} in the app, on every screen.
          </p>
          <button type="button" className="rvdev-tray-ghost" onClick={() => setTip(false)}>
            Got it
          </button>
        </div>
      )}
      {source.inner && !global && (
        <p className="rvdev-scope-note">This part of the {name} is changed for this instance only. Claude will add the override when it commits.</p>
      )}
    </>
  );
}

// --- fields --------------------------------------------------------------------------

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rvdev-dsection">
      <header className="rvdev-dsection-head">
        <h3>{title}</h3>
        {action}
      </header>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="rvdev-drow">{children}</div>;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rvdev-dempty">{children}</p>;
}

function AddButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="rvdev-dadd" title={title} aria-label={title} onClick={onClick}>
      <G>
        <path d="M6 2v8M2 6h8" />
      </G>
    </button>
  );
}

function RemoveButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="rvdev-dtoggle" title={title} aria-label={title} onClick={onClick}>
      <G>
        <path d="M2.5 6h7" />
      </G>
    </button>
  );
}

function IconToggle({ on, title, onClick, children }: { on: boolean; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={on ? "rvdev-dtoggle is-on" : "rvdev-dtoggle"} title={title} aria-label={title} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

function Check({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <label className="rvdev-check">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="rvdev-check-box" aria-hidden>
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 6.2 5 8.5l4.5-5" />
        </svg>
      </span>
      {label}
    </label>
  );
}

/** a design tool's number field: an icon or letter at the left, the value, and a unit. The icon is a
 *  scrub handle (drag left/right, ⇧ for ×10; a click without a drag focuses the value), the
 *  input steps with ↑/↓ (⇧ ×10). Typing and scrubbing PREVIEW on the element; Enter, blur, an
 *  arrow step or the scrub's release commits; Escape puts it back. */
function Num({
  icon,
  title,
  value,
  unit,
  min = -Infinity,
  max = Infinity,
  step = 1,
  readOnly,
  onChange,
}: {
  icon: ReactNode;
  title?: string;
  value: number;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  readOnly?: boolean;
  onChange?: (v: number) => void;
}) {
  const live = useContext(Live);
  const [draft, setDraft] = useState<string | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  /** The committed value the current interaction started from. */
  const start = useRef(value);
  const escaped = useRef(false);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const parse = (raw: string): number | null => {
    const v = parseFloat(raw);
    return Number.isFinite(v) ? clamp(v) : null;
  };
  const commit = (v: number | null) => {
    if (v === null || v === start.current || !onChange) return live.cancel();
    onChange(v);
    start.current = v;
  };
  const scrub = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (readOnly || !onChange || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const from = value;
    start.current = value;
    let last = value;
    let moved = false;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) < 2) return;
      if (!moved) setScrubbing(true);
      moved = true;
      const next = clamp(from + Math.round((ev.clientX - startX) / 2) * step * (ev.shiftKey ? 10 : 1));
      if (next === last) return;
      last = next;
      if (next === start.current) live.cancel();
      else live.preview(() => onChange(next));
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      setScrubbing(false);
      if (moved) commit(last);
      else ref.current?.focus();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const shown = draft ?? (value >= 9999 ? "∞" : String(value));
  return (
    <span className={`rvdev-num${readOnly ? " is-readonly" : ""}${scrubbing ? " is-scrubbing" : ""}`} title={title}>
      <span className="rvdev-num-icon" onPointerDown={scrub} aria-hidden>
        {icon}
      </span>
      <input
        ref={ref}
        className="rvdev-num-input"
        value={shown}
        readOnly={readOnly}
        aria-label={title}
        inputMode="decimal"
        spellCheck={false}
        onFocus={(e) => {
          start.current = value;
          escaped.current = false;
          e.currentTarget.select();
        }}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = parse(e.target.value);
          if (v === null || !onChange) return;
          if (v === start.current) live.cancel();
          else live.preview(() => onChange(v));
        }}
        onBlur={(e) => {
          if (!escaped.current && draft !== null) commit(parse(e.target.value));
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            escaped.current = true;
            setDraft(null);
            live.cancel();
            e.currentTarget.blur();
          }
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && onChange && !readOnly) {
            e.preventDefault();
            e.stopPropagation();
            const d = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1) * step;
            const from = (draft !== null ? parse(draft) : null) ?? value;
            setDraft(null);
            commit(clamp(from + d));
          }
        }}
      />
      {unit && <span className="rvdev-num-unit">{unit}</span>}
    </span>
  );
}

/** W / H with a design tool's Fixed · Hug · Fill beside the value. */
function SizeField({ axis, mode, value, onChange }: { axis: "W" | "H"; mode: SizeMode; value: number; onChange: (mode: SizeMode, px: number) => void }) {
  const name = axis === "W" ? "Width" : "Height";
  return (
    <span className={mode === "fixed" ? "rvdev-size" : "rvdev-size is-auto"}>
      <Num icon={axis} title={name} value={value} min={0} readOnly={mode !== "fixed"} onChange={(v) => onChange("fixed", v)} />
      <Menu
        label={`${name} sizing`}
        compact
        value={mode}
        options={[
          { v: "fixed", label: "Fixed", detail: `${value}px` },
          { v: "hug", label: "Hug", detail: "content" },
          { v: "fill", label: "Fill", detail: "container" },
        ]}
        onChange={(v) => onChange(v as SizeMode, value)}
      />
    </span>
  );
}

/** A segmented control with a thumb that slides to the chosen option. Commits on click. */
function Seg({ label, value, options, onChange }: { label: string; value: string; options: { v: string; title: string; icon: ReactNode }[]; onChange: (v: string) => void }) {
  const i = options.findIndex((o) => o.v === value);
  return (
    <div className="rvdev-dseg" role="group" aria-label={label} style={{ "--n": options.length, "--i": Math.max(i, 0) } as React.CSSProperties}>
      <span className={i < 0 ? "rvdev-dseg-thumb is-none" : "rvdev-dseg-thumb"} aria-hidden />
      {options.map((o) => (
        <button key={o.v} type="button" className={o.v === value ? "rvdev-dseg-btn is-on" : "rvdev-dseg-btn"} title={o.title} aria-label={o.title} aria-pressed={o.v === value} onClick={() => onChange(o.v)}>
          {o.icon}
        </button>
      ))}
    </div>
  );
}

type MenuOption = { v: string; label: string; detail?: string; weight?: string };

/** a design tool's dropdown: a quiet field that opens a glass list. Hovering or arrowing onto an
 *  option previews it on the element; a click or Enter commits it; Escape, a click away or
 *  moving off puts the element back. The list is `position: fixed` so the island's scroll
 *  never clips it. */
function Menu({
  label,
  value,
  options,
  onChange,
  compact,
  mono,
}: {
  label: string;
  value: string;
  options: MenuOption[];
  onChange: (v: string) => void;
  compact?: boolean;
  mono?: boolean;
}) {
  const live = useContext(Live);
  const [open, setOpen] = useState<{ top: number; left: number; width: number; up: boolean } | null>(null);
  const [active, setActive] = useState(0);
  const start = useRef(value);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = options.find((o) => o.v === value);

  const show = () => {
    const r = btn.current!.getBoundingClientRect();
    const h = Math.min(options.length * 28 + 8, 320);
    const up = r.bottom + 4 + h > window.innerHeight - 8;
    start.current = value;
    setActive(Math.max(0, options.findIndex((o) => o.v === value)));
    setOpen({ top: up ? r.top - 4 - h : r.bottom + 4, left: r.left, width: Math.max(r.width, compact ? 148 : r.width), up });
  };
  const close = (pick?: string) => {
    setOpen(null);
    if (pick !== undefined && pick !== start.current) onChange(pick);
    else live.cancel();
    btn.current?.focus({ preventScroll: true });
  };
  const hoverTo = (i: number) => {
    setActive(i);
    const v = options[i]!.v;
    if (v === start.current) live.cancel();
    else live.preview(() => onChange(v));
  };

  useEffect(() => {
    if (!open) return;
    list.current?.focus({ preventScroll: true });
    const down = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close();
    };
    const scroll = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("mousedown", down, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", () => close(), { once: true });
    return () => {
      document.removeEventListener("mousedown", down, true);
      window.removeEventListener("scroll", scroll, true);
    };
    // `close` is stable enough: it reads refs and the latest props via the closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`rvdev-menu${compact ? " is-compact" : ""}${mono ? " is-mono" : ""}${open ? " is-open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={!!open}
        aria-label={label}
        title={label}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            if (!open) show();
          }
        }}
      >
        <span className="rvdev-menu-value">{current?.label ?? value}</span>
        <svg className="rvdev-menu-caret" viewBox="0 0 12 12" width="10" height="10" aria-hidden>
          <path d="M3 4.5 6 7.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          ref={list}
          className={open.up ? "rvdev-pop rvdev-menu-list is-up" : "rvdev-pop rvdev-menu-list"}
          style={{ top: open.top, left: open.left, minWidth: open.width }}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          aria-activedescendant={`${id}-${active}`}
          onMouseLeave={() => live.cancel()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              hoverTo((active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
            } else if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              close(options[active]!.v);
            } else if (e.key === "Escape" || e.key === "Tab") {
              e.preventDefault();
              close();
            }
          }}
        >
          {options.map((o, i) => (
            <div
              key={o.v}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o.v === start.current}
              className={`rvdev-menu-item${i === active ? " is-active" : ""}${o.v === start.current ? " is-current" : ""}`}
              onMouseEnter={() => hoverTo(i)}
              onClick={() => close(o.v)}
            >
              <svg className="rvdev-menu-check" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M2.5 6.2 5 8.5l4.5-5" />
              </svg>
              <span className="rvdev-menu-label" style={o.weight ? { fontWeight: Number(o.weight) } : undefined}>
                {o.label}
              </span>
              {o.detail && <span className="rvdev-menu-detail">{o.detail}</span>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** A paint row: swatch + token name opens the picker; opacity beside it; the minus removes. */
function PaintRow({
  paint,
  scales,
  label,
  onChange,
  onRemove,
}: {
  paint: Paint;
  scales: Scales;
  label?: string;
  onChange: (token: ColorToken | null, alpha: number) => void;
  onRemove?: () => void;
}) {
  const live = useContext(Live);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  /** The committed token when the picker opened: while a swatch is previewed, `paint` is
   *  the preview, and comparing against it would make clicking that swatch a no-op. */
  const start = useRef(paint.token?.name);
  const toggle = () => {
    if (!open) start.current = paint.token?.name;
    setOpen(!open);
  };
  return (
    <div className="rvdev-paint">
      <button ref={btn} type="button" className={open ? "rvdev-paint-swatch is-open" : "rvdev-paint-swatch"} onClick={toggle} title="Change color" aria-expanded={open}>
        <span className="rvdev-swatch" style={{ "--c": paint.token ? paint.token.hex : paint.raw } as React.CSSProperties} />
        <span className="rvdev-paint-name">{label ?? paint.token?.name ?? paint.raw}</span>
      </button>
      <Num icon={<OpacityGlyph />} title="Opacity" value={paint.alpha} unit="%" min={0} max={100} onChange={(a) => onChange(paint.token, a)} />
      {onRemove ? <RemoveButton title="Remove" onClick={onRemove} /> : <span className="rvdev-dtoggle-spacer" />}
      {open && (
        <SwatchPicker
          anchor={btn.current}
          scales={scales}
          current={scales.colors.find((c) => c.name === start.current) ?? null}
          onHover={(tok) => (tok && tok.name !== start.current ? live.preview(() => onChange(tok, paint.alpha)) : live.cancel())}
          onPick={(tok) => {
            setOpen(false);
            if (tok.name === start.current) live.cancel();
            else onChange(tok, paint.alpha);
          }}
          onClose={() => {
            live.cancel();
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** The token palette as swatches, grouped by family, with a filter. Tokens only (rule 3).
 *  It opens beside the island, the way a design tool's colour picker opens beside its panel. */
function SwatchPicker({
  anchor,
  scales,
  current,
  onHover,
  onPick,
  onClose,
}: {
  anchor: HTMLElement | null;
  scales: Scales;
  current: ColorToken | null;
  onHover: (t: ColorToken | null) => void;
  onPick: (t: ColorToken) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [hot, setHot] = useState<ColorToken | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);
  const W = 280;
  const H = 360;
  const rect = anchor?.getBoundingClientRect();
  const island = anchor?.closest(".rvdev-island")?.getBoundingClientRect();
  const beside = island && island.left - W - 10 >= 8;
  const left = beside ? island!.left - W - 10 : rect ? Math.max(8, Math.min(rect.left, window.innerWidth - W - 8)) : 100;
  const top = rect ? Math.max(8, Math.min(beside ? rect.top - 12 : rect.bottom + 6, window.innerHeight - H - 8)) : 100;
  const families = ["semantic", ...scales.families.filter((f) => scales.colors.some((c) => c.family === f && f !== "semantic"))];
  const match = (c: ColorToken) => !q || c.name.includes(q.toLowerCase());
  const shown = hot ?? current;
  const hover = (c: ColorToken | null) => {
    setHot(c);
    onHover(c);
  };
  return (
    <div ref={ref} className="rvdev-pop rvdev-picker" style={{ top, left, width: W, maxHeight: H }} role="dialog" aria-label="Color tokens">
      <div className="rvdev-picker-head">
        <span className="rvdev-swatch is-lg" style={{ "--c": shown?.hex ?? "transparent" } as React.CSSProperties} />
        <span className="rvdev-picker-now">
          <b>{shown?.name ?? "No token"}</b>
          <span>{shown?.hex ?? "Pick a colour token"}</span>
        </span>
      </div>
      <input className="rvdev-picker-search" placeholder="Search tokens" value={q} onChange={(e) => setQ(e.target.value)} autoFocus spellCheck={false} />
      <div className="rvdev-picker-body" onMouseLeave={() => hover(null)}>
        {families.map((f) => {
          const list = scales.colors.filter((c) => (f === "semantic" ? c.family === "semantic" : c.family === f) && match(c));
          if (!list.length) return null;
          return (
            <div key={f} className="rvdev-picker-family">
              <div className="rvdev-picker-family-name">{f === "semantic" ? "Semantic" : f}</div>
              <div className="rvdev-picker-grid">
                {list.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    className={current?.name === c.name ? "rvdev-picker-swatch is-on" : "rvdev-picker-swatch"}
                    style={{ background: c.hex }}
                    title={`${c.name} · ${c.hex}`}
                    aria-label={c.name}
                    onMouseEnter={() => hover(c)}
                    onFocus={() => hover(c)}
                    onClick={() => onPick(c)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One effect: its kind, its step (with what the step resolves to, so X · Y · Blur · Spread
 *  are still readable), its colour where a colour applies, an eye and a minus. */
function EffectRow({ effect, scales, onChange, onRemove }: { effect: Effect; scales: Scales; onChange: (patch: Partial<Effect>) => void; onRemove: () => void }) {
  const steps: MenuOption[] =
    effect.kind === "shadow"
      ? scales.shadow.map((s) => ({ v: s.name, label: s.name, detail: shadowDetail(s.value) }))
      : effect.kind === "inner"
        ? scales.insetShadow.map((s) => ({ v: s.name, label: s.name, detail: shadowDetail(s.value) }))
        : scales.blur.map((s) => ({ v: s.name, label: s.name, detail: `${s.px}px` }));
  const paint: Paint = { token: effect.color, raw: effect.color?.hex ?? "#000000", alpha: effect.alpha };
  return (
    <div className={effect.on ? "rvdev-effect" : "rvdev-effect is-off"}>
      <div className="rvdev-drow">
        <Menu
          label="Effect type"
          value={effect.kind}
          options={[
            { v: "shadow", label: "Drop shadow" },
            { v: "inner", label: "Inner shadow" },
            { v: "blur", label: "Layer blur" },
            { v: "backdrop", label: "Background blur" },
            { v: "glass", label: "Glass" },
          ]}
          onChange={(v) => onChange({ kind: v as Effect["kind"] })}
        />
        <button type="button" className="rvdev-dtoggle" title={effect.on ? "Hide effect" : "Show effect"} aria-label={effect.on ? "Hide effect" : "Show effect"} aria-pressed={!effect.on} onClick={() => onChange({ on: !effect.on })}>
          {effect.on ? <EyeGlyph /> : <EyeOffGlyph />}
        </button>
        <RemoveButton title="Remove effect" onClick={onRemove} />
      </div>
      <div className="rvdev-drow">
        <Menu mono label={effect.kind === "glass" ? "Frost" : "Step"} value={effect.step || "custom"} options={effect.step ? steps : [{ v: "custom", label: "custom" }, ...steps]} onChange={(v) => v !== "custom" && onChange({ step: v })} />
        {effect.kind === "glass" && <Num icon={<OpacityGlyph />} title="Tint" value={effect.tint} unit="%" min={0} max={100} onChange={(tint) => onChange({ tint })} />}
        <span className="rvdev-dtoggle-spacer" />
        <span className="rvdev-dtoggle-spacer" />
      </div>
      {(effect.kind === "shadow" || effect.kind === "inner") && (
        <PaintRow paint={paint} scales={scales} label={effect.color ? undefined : "Default"} onChange={(tok, a) => onChange({ color: tok, alpha: a })} />
      )}
    </div>
  );
}


/** `0 4px 6px -1px rgb(0 0 0 / 0.1), …` → `X 0 · Y 4 · B 6 · S -1 · 10%` for the first layer. */
function shadowDetail(value: string): string {
  const first = value.split(/,(?![^(]*\))/)[0]!.trim().replace(/^inset\s+/, "");
  const nums = first.replace(/rgba?\([^)]*\)/, "").trim().split(/\s+/).map((v) => parseFloat(v) || 0);
  const alpha = /\/\s*([\d.]+)\)/.exec(first)?.[1];
  const [x = 0, y = 0, b = 0, s = 0] = nums;
  return `${x} ${y} ${b} ${s}${alpha ? ` · ${Math.round(Number(alpha) * 100)}%` : ""}`;
}

// --- glyphs: drawn, one stroke weight, a design tool's vocabulary ------------------------------

const G = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
const FlowGlyph = ({ kind }: { kind: Flow }) => (
  <G>
    {kind === "col" && (
      <>
        <rect x="2.5" y="1.5" width="7" height="3.5" rx="0.8" />
        <rect x="2.5" y="7" width="7" height="3.5" rx="0.8" />
      </>
    )}
    {kind === "row" && (
      <>
        <rect x="1.5" y="2.5" width="3.5" height="7" rx="0.8" />
        <rect x="7" y="2.5" width="3.5" height="7" rx="0.8" />
      </>
    )}
    {kind === "wrap" && (
      <>
        <rect x="1.5" y="1.5" width="3.5" height="3.5" rx="0.8" />
        <rect x="7" y="1.5" width="3.5" height="3.5" rx="0.8" />
        <rect x="1.5" y="7" width="3.5" height="3.5" rx="0.8" />
      </>
    )}
    {kind === "grid" && (
      <>
        <rect x="1.5" y="1.5" width="3.5" height="3.5" rx="0.8" />
        <rect x="7" y="1.5" width="3.5" height="3.5" rx="0.8" />
        <rect x="1.5" y="7" width="3.5" height="3.5" rx="0.8" />
        <rect x="7" y="7" width="3.5" height="3.5" rx="0.8" />
      </>
    )}
    {kind === "block" && <rect x="1.5" y="1.5" width="9" height="9" rx="0.8" />}
  </G>
);
const GapGlyph = () => (
  <G>
    <path d="M2 2v8M10 2v8M4.5 6h3" />
  </G>
);
const PadGlyph = ({ side }: { side: "t" | "r" | "b" | "l" | "x" | "y" }) => (
  <G>
    <rect x="1.5" y="1.5" width="9" height="9" rx="1" opacity="0.45" />
    {side === "t" && <path d="M3.5 3.5h5" />}
    {side === "b" && <path d="M3.5 8.5h5" />}
    {side === "l" && <path d="M3.5 3.5v5" />}
    {side === "r" && <path d="M8.5 3.5v5" />}
    {side === "x" && <path d="M3.5 3.5v5M8.5 3.5v5" />}
    {side === "y" && <path d="M3.5 3.5h5M3.5 8.5h5" />}
  </G>
);
const SidesGlyph = () => (
  <G>
    <rect x="1.5" y="1.5" width="9" height="9" rx="1" />
    <path d="M1.5 6h9M6 1.5v9" opacity="0.5" />
  </G>
);
const OpacityGlyph = () => (
  <G>
    <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" />
    <path d="M6 1.5v9M1.5 6h9" opacity="0.5" />
    <path d="M1.5 4.5h4.5v4.5h4.5" opacity="0.5" />
  </G>
);
const RadiusGlyph = () => (
  <G>
    <path d="M2 10V6a4 4 0 0 1 4-4h4" />
  </G>
);
/** One corner of the independent-corners grid: the radius glyph turned to face it. */
const CornerGlyph = ({ at }: { at: "TL" | "TR" | "BR" | "BL" }) => (
  <G>
    <path d="M2.5 10V6.5a4 4 0 0 1 4-4H10" transform={`rotate(${{ TL: 0, TR: 90, BR: 180, BL: 270 }[at]} 6 6)`} />
  </G>
);
const CornersGlyph = () => (
  <G>
    <path d="M2 4.5V3a1 1 0 0 1 1-1h1.5M7.5 2H9a1 1 0 0 1 1 1v1.5M10 7.5V9a1 1 0 0 1-1 1H7.5M4.5 10H3a1 1 0 0 1-1-1V7.5" />
  </G>
);
const WeightGlyph = () => (
  <G>
    <path d="M2 3h8M2 6h8M2 9h8" strokeWidth="1" />
  </G>
);
const SizeGlyph = () => (
  <G>
    <path d="M2 10 5 2l3 8M3 7.5h4M10 6v4" />
  </G>
);
const LeadingGlyph = () => (
  <G>
    <path d="M5 3h5M5 6h5M5 9h5M2 2v8M1 3l1-1 1 1M1 9l1 1 1-1" />
  </G>
);
const TrackingGlyph = () => (
  <G>
    <path d="M3 9 5.5 3 8 9M4 7h3M1 11h10" />
  </G>
);
const AlignGlyph = ({ kind }: { kind: "left" | "center" | "right" | "justify" }) => (
  <G>
    <path d="M2 2.5h8" />
    <path d={kind === "left" ? "M2 6h5" : kind === "center" ? "M3.5 6h5" : kind === "right" ? "M5 6h5" : "M2 6h8"} />
    <path d="M2 9.5h8" />
  </G>
);
const EyeGlyph = () => (
  <G>
    <path d="M1 6s2-3.5 5-3.5S11 6 11 6s-2 3.5-5 3.5S1 6 1 6z" />
    <circle cx="6" cy="6" r="1.5" />
  </G>
);
const EyeOffGlyph = () => (
  <G>
    <path d="M1 6s2-3.5 5-3.5S11 6 11 6s-2 3.5-5 3.5S1 6 1 6z" opacity="0.5" />
    <path d="M2 10 10 2" />
  </G>
);
const ComponentGlyph = () => (
  <svg viewBox="0 0 12 12" width="11" height="11" fill="currentColor" aria-hidden>
    <path d="M6 1 3.5 3.5 6 6l2.5-2.5zM3.5 3.5 1 6l2.5 2.5L6 6zM8.5 3.5 6 6l2.5 2.5L11 6zM6 6 3.5 8.5 6 11l2.5-2.5z" />
  </svg>
);
const InstanceGlyph = () => (
  <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
    <path d="M6 1.5 10.5 6 6 10.5 1.5 6z" />
  </svg>
);
