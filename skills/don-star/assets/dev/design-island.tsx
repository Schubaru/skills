// The Design tool — a floating island on the review board, its own tool beside dev mode
// (the author, 2026-10-13: "make it its own floating island … glassy and modern, and very smooth").
//
// Dev mode's panel DESCRIBES a screen (Inspect · Code · Resources · Export); this CHANGES
// one. So it is not a tab of that panel but a glass island over the canvas, inset from the
// right edge the way a design tool UI3's properties panel floats, draggable by its header and
// remembered where it was put. With nothing selected it is just its header.
//
// What it shares with dev mode is picking (picker.ts) and the edits tray. What it does NOT
// share is the measure layer: here the canvas wears a design tool's selection, an outline with four
// handles, the layer's name above and its live W × H below, nothing else.

import { useEffect, useMemo, useRef, useState } from "react";
import { DesignPanel } from "./design";
import { sourceOf } from "./edits";
import { nearestComposite } from "./inspect";
import { describe, intersect, usePicker, useRects, type Pick } from "./picker";
import { EditsTray } from "./tray";
import "./dev.css";

const POS_KEY = "rvdev:island";
const WIDTH = 280;
const EDGE = 12;
/** Below the board's top bar, so the island never covers its controls. */
const DEFAULT_POS = { right: EDGE, top: 64 };

type Pos = { right: number; top: number };

function clampPos(p: Pos): Pos {
  return {
    right: Math.min(Math.max(p.right, EDGE), Math.max(EDGE, window.innerWidth - WIDTH - EDGE)),
    top: Math.min(Math.max(p.top, EDGE), Math.max(EDGE, window.innerHeight - 64)),
  };
}

function loadPos(): Pos {
  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) ?? "null") as Pos | null;
    if (saved && Number.isFinite(saved.right) && Number.isFinite(saved.top)) return clampPos(saved);
  } catch {
    /* private mode or junk: the default spot */
  }
  return DEFAULT_POS;
}

/** A layer name the way a design tool's layers panel would print it: the component, else the role. */
function layerName(el: Element): string {
  const owner = nearestComposite(el);
  if (owner) return owner.name;
  const tag = el.tagName.toLowerCase();
  if (/^h[1-6]$|^(?:p|span|label|strong|em|small|li)$/.test(tag)) return "Text";
  return { img: "Image", svg: "Icon", button: "Button", a: "Link", input: "Input", textarea: "Input", select: "Select", ul: "List", ol: "List", nav: "Nav", section: "Section", header: "Header", footer: "Footer" }[tag] ?? "Frame";
}

export function DesignIsland({ onClose }: { onClose: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const islandRef = useRef<HTMLElement>(null);
  const { picking, setPicking, booting, setBooting, hover, sel, setSel } = usePicker("board", rootRef);
  const [pos, setPos] = useState<Pos>(loadPos);
  const [dragging, setDragging] = useState(false);
  const [, setViewport] = useState(0);

  useEffect(() => {
    const onResize = () => {
      setPos((p) => clampPos(p));
      setViewport((n) => n + 1);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Focus follows the selection, so ↑/↓ walk the tree on the press after a pick.
  useEffect(() => {
    if (sel) islandRef.current?.focus({ preventScroll: true });
  }, [sel]);

  // Global is held against the element it was turned on for, so every new pick starts on
  // Instance: editing a component for everyone is a choice made each time, never inherited.
  const [globalFor, setGlobalFor] = useState<Element | null>(null);
  const global = !!sel && globalFor === sel.el;
  const source = useMemo(() => (sel ? sourceOf(sel.el, sel.t.doc.location.pathname.startsWith("/design-system"), global) : null), [sel, global]);
  // The canvas wears the panel's colour: purple for anything of a design-system component.
  const tone = !source ? null : source.component ? "component" : source.scope === "instance" && source.copies > 1 ? "shared" : source.scope;
  const name = sel ? layerName(sel.el) : null;
  const tag = sel ? sel.el.tagName.toLowerCase() : null;

  /** The header is the handle. Buttons in it stay buttons. */
  const drag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const head = e.currentTarget;
    const from = { x: e.clientX, y: e.clientY, ...pos };
    let last = pos;
    head.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (ev: PointerEvent) => {
      last = clampPos({ right: from.right - (ev.clientX - from.x), top: from.top + (ev.clientY - from.y) });
      setPos(last);
    };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      setDragging(false);
      try {
        localStorage.setItem(POS_KEY, JSON.stringify(last));
      } catch {
        /* the spot just won't be remembered */
      }
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  };

  const hint = !picking ? "Picking is off" : booting ? "Starting that screen…" : "Click any element to edit it";

  return (
    <div className="rvdev-root rvdev-design-root" ref={rootRef} data-rvdev="">
      <SelectionLayer sel={sel} hover={picking && hover?.el !== sel?.el ? hover : null} tone={tone} global={global || source?.scope === "component"} name={name} />
      <EditsTray />

      <aside
        ref={islandRef}
        className={`rvdev-island${sel ? "" : " is-empty"}${dragging ? " is-dragging" : ""}`}
        style={{ right: pos.right, top: pos.top, width: WIDTH, maxHeight: window.innerHeight - pos.top - EDGE }}
        aria-label="Design"
        tabIndex={-1}
        // ↑ selects the parent, ↓ the first child; Esc lets go. Never from inside a field or
        // a menu: there the keys belong to the control.
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || !sel) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setSel(null);
            return;
          }
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          const next = e.key === "ArrowUp" ? sel.el.parentElement : (sel.el.firstElementChild ?? null);
          if (!next || next === sel.t.doc.documentElement) return;
          e.preventDefault();
          e.stopPropagation();
          setSel({ t: sel.t, el: next });
        }}
      >
        <header className="rvdev-island-head" onPointerDown={drag}>
          <span className="rvdev-island-grabber" aria-hidden />
          <span className="rvdev-island-title">
            {sel ? (
              <>
                <b title={describe(sel.el)}>{name}</b>
                <code>{tag}</code>
              </>
            ) : (
              <>
                <b>Design</b>
                <small>{hint}</small>
              </>
            )}
          </span>
          <button
            type="button"
            className={picking ? "rvdev-island-btn is-on" : "rvdev-island-btn"}
            onClick={() =>
              setPicking((p) => {
                if (p) setBooting(false);
                return !p;
              })
            }
            title={picking ? "Stop picking" : "Pick an element"}
            aria-label={picking ? "Stop picking" : "Pick an element"}
            aria-pressed={picking}
          >
            <PickGlyph />
          </button>
          <button type="button" className="rvdev-island-btn" onClick={onClose} title="Close Design" aria-label="Close Design">
            <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden>
              <path d="M3 3l6 6M9 3l-6 6" />
            </svg>
          </button>
        </header>

        <div className="rvdev-island-body">
          <div className="rvdev-island-scroll">
            {sel && <DesignPanel key={describe(sel.el)} t={sel.t} el={sel.el} label={describe(sel.el)} global={global} onGlobal={(g) => setGlobalFor(g ? sel.el : null)} />}
          </div>
        </div>
      </aside>
    </div>
  );
}

/** a design tool's selection on the canvas. The outline glides when the selection moves to another
 *  element and tracks the element frame by frame otherwise, so an edit's new size reads in
 *  the W × H pill as it happens. */
function SelectionLayer({ sel, hover, tone, global, name }: { sel: Pick | null; hover: Pick | null; tone: string | null; global: boolean; name: string | null }) {
  const s = useRects(sel);
  const h = useRects(hover);
  const [glide, setGlide] = useState(false);
  const selEl = sel?.el;
  const prev = useRef<Element | undefined>(undefined);
  useEffect(() => {
    const had = prev.current;
    prev.current = selEl;
    if (!had || !selEl) return;
    setGlide(true);
    const id = window.setTimeout(() => setGlide(false), 240);
    return () => window.clearTimeout(id);
  }, [selEl]);

  const hDrawn = h ? (h.clip ? intersect(h.rect, h.clip) : h.rect) : null;
  const sDrawn = s ? (s.clip ? intersect(s.rect, s.clip) : s.rect) : null;
  const whole = s && sDrawn && sDrawn.width === s.rect.width && sDrawn.height === s.rect.height;
  return (
    <>
      {hDrawn && <div className="rvdev-sel is-hover" style={{ left: hDrawn.left, top: hDrawn.top, width: hDrawn.width, height: hDrawn.height }} />}
      {s && sDrawn && (
        <div
          className={`rvdev-sel is-selected is-${tone ?? "instance"}${global ? " is-global" : ""}${glide ? " is-glide" : ""}`}
          style={{ left: sDrawn.left, top: sDrawn.top, width: sDrawn.width, height: sDrawn.height }}
        >
          {whole && (
            <>
              <i className="rvdev-sel-handle is-tl" />
              <i className="rvdev-sel-handle is-tr" />
              <i className="rvdev-sel-handle is-br" />
              <i className="rvdev-sel-handle is-bl" />
            </>
          )}
          <span className="rvdev-sel-name">
            {tone === "component" && <ComponentMark />}
            {name}
          </span>
          {/* The page's own pixels, not the board's: a zoomed-out canvas would be wrong by the zoom. */}
          <span className="rvdev-sel-size">
            {Math.round(s.rect.width / s.scale)} × {Math.round(s.rect.height / s.scale)}
          </span>
        </div>
      )}
    </>
  );
}

const ComponentMark = () => (
  <svg viewBox="0 0 12 12" width="9" height="9" fill="currentColor" aria-hidden>
    <path d="M6 1 3.5 3.5 6 6l2.5-2.5zM3.5 3.5 1 6l2.5 2.5L6 6zM8.5 3.5 6 6l2.5 2.5L11 6zM6 6 3.5 8.5 6 11l2.5-2.5z" />
  </svg>
);

const PickGlyph = () => (
  <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 2.5 10.5 6 7 7l-1 3.5z" />
    <path d="m7.2 7.2 3.3 3.3" />
  </svg>
);
