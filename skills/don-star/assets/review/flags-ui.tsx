// The header's "Features" pill and its popover (2026-09-28): one row per flag in
// src/flags.ts, a switch each, changes applied on the spot. The header's own switch turns
// every flag on or off; it reads on only when all of them are. The pill is the page
// switcher's twin (`rv-page-trigger`), directly to its right. The board owns the OFF set
// and writes it to the URL (`?off=`, app.tsx); this file only draws it.
//
// THE DEVICE (the reviewer, 2026-10-02: "one control, similar segmented control inside the feature
// flags box"): on a `platforms` board the popover opens on Web | iPhone | Android (the two
// phones alone in mobile view). The pill itself carries no device indicator, only the
// off count (the reviewer, 2026-10-02). The board owns the pick (`look`).

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { CaretDown } from "./icons";
import { FLAGS, type FlagKey, type OffSet } from "../review-flags";
import { screenOff } from "./look";
import type { Flow, Screen } from "./model";
import { SegThumb } from "./seg-thumb";

/** The flag that turns a screen off, if any: the flow's `requires` then the screen's own. */
export function screenOffFlag(off: OffSet, flow: Flow, screen: Screen): FlagKey | null {
  return screenOff(off, flow, screen);
}

export function FlagsPill<L extends string = string>({
  flags,
  off,
  onChange,
  look,
}: {
  /** The flags this project declares (ReviewProject.flags), in registry order. */
  flags: readonly FlagKey[];
  off: OffSet;
  onChange: (next: Set<FlagKey>) => void;
  /** The device every frame is shown on, when the board has one (app.tsx `pickLook`). */
  look?: { options: { id: L; label: string; title: string }[]; value: L; onPick: (next: L) => void };
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const defs = FLAGS.filter((f) => flags.includes(f.key));
  const offCount = defs.filter((f) => off.has(f.key)).length;

  // Same dismissal as the page picker: outside click or Escape. Escape hands
  // focus back to the pill so the keyboard never lands nowhere.
  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = (key: FlagKey, on: boolean) => {
    const next = new Set(off);
    if (on) next.delete(key);
    else next.add(key);
    onChange(next);
  };

  return (
    <div ref={boxRef} style={{ position: "relative", flexShrink: 0, alignSelf: "center" }}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-popover` : undefined}
        title="Switch features off to see the app without them"
        className={open ? "rv-page-trigger is-open" : "rv-page-trigger"}
      >
        <span className="rv-title">{defs.length ? "Features" : "Device"}</span>
        {offCount > 0 ? <span className="rv-flags-count">{offCount} off</span> : null}
        <CaretDown size={11} style={{ transform: open ? "rotate(180deg)" : undefined, transition: "transform 120ms" }} />
      </button>
      {open ? (
        <div
          id={`${id}-popover`}
          role="dialog"
          aria-label="Features"
          className="rv-menu rv-flags-pop"
          style={{ top: "100%", left: 0, marginTop: 8 }}
        >
          {look ? (
            <>
              <div className="rv-seg is-grow" role="group" aria-label="Show frames on" style={{ margin: "4px 4px 8px" }}>
                <SegThumb />
                {look.options.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => look.onPick(o.id)}
                    aria-pressed={look.value === o.id}
                    title={o.title}
                    className={look.value === o.id ? "rv-seg-btn is-label is-on" : "rv-seg-btn is-label"}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              {defs.length > 0 && <div className="rv-menu-sep" />}
            </>
          ) : null}
          {defs.length > 0 && (<>
          <label className="rv-flags-head">
            <span>Features</span>
            <input
              ref={firstRef}
              type="checkbox"
              role="switch"
              className="rv-switch"
              aria-label="All features"
              checked={offCount === 0}
              onChange={(e) => onChange(e.target.checked ? new Set() : new Set(defs.map((f) => f.key)))}
            />
          </label>
          <div className="rv-menu-sep" />
          </>)}
          {defs.map((f) => {
            const on = !off.has(f.key);
            return (
              <Fragment key={f.key}>
              <label className="rv-flags-row">
                <span className="rv-flags-text">
                  <span className="rv-flags-name">{f.label}</span>
                  <span className="rv-flags-desc">{f.description}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="rv-switch"
                  checked={on}
                  onChange={(e) => toggle(f.key, e.target.checked)}
                />
              </label>
              </Fragment>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
