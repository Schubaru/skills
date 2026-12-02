import { useEffect, useLayoutEffect } from "react";

/** A reviewer's field keeps the keyboard until the reviewer leaves it.
 *
 *  Focus slips out of a comment field without the reviewer doing anything:
 *  the board boots screens in iframes it never shows (the snapshot warmer,
 *  capture-only frames) and a screen that focuses its first field on arrival
 *  pulls focus into that frame, which is then torn down, leaving <body>. The
 *  next letters then fire the board's shortcuts (E opens the wheel, V the
 *  pointer, C comments, / cursor chat) instead of landing in the comment.
 *
 *  So the last board field the reviewer typed in holds the keyboard until they
 *  leave it on purpose: a press anywhere outside it (board or screen), Tab, or
 *  Escape. Until then, a lost focus is put straight back (caret and all), and
 *  a typed key that finds no field is handed to it before any shortcut sees
 *  it. Focusing during keydown makes the browser insert that key there. */

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

let held: Field | null = null;
let caret: [number, number] | null = null;

function isField(el: EventTarget | null): el is Field {
  const e = el as HTMLElement | null;
  if (!e || typeof e.tagName !== "string") return false;
  // Dev mode and the Design island own their fields' focus: Enter there commits a value
  // and LEAVES the field, which this must not undo.
  if (e.closest?.("[data-rvdev]")) return false;
  if (e.tagName === "TEXTAREA" || e.isContentEditable) return true;
  if (e.tagName !== "INPUT") return false;
  const type = (e as HTMLInputElement).type;
  return !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(type);
}

function hasCaret(el: Field): el is HTMLInputElement | HTMLTextAreaElement {
  return "setSelectionRange" in el && typeof (el as HTMLInputElement).selectionStart === "number";
}

/** The held field, if it can still take the keyboard. */
function holder(): Field | null {
  if (!held) return null;
  if (!held.isConnected || held.getClientRects().length === 0 || (held as HTMLTextAreaElement).disabled) {
    held = null;
    return null;
  }
  return held;
}

function giveBack(f: Field) {
  f.focus({ preventScroll: true });
  if (caret && hasCaret(f)) {
    try {
      f.setSelectionRange(caret[0], caret[1]);
    } catch {
      /* an input type without a selection */
    }
  }
}

const handled = new WeakSet<Event>();

/** For the board's key handlers, first thing: true means the key belonged to
 *  a field focus slipped out of, and it has been handed back there. The
 *  caller then does nothing with it. Safe to call twice on one event. */
export function reclaimKey(e: KeyboardEvent): boolean {
  if (handled.has(e)) return true;
  const f = holder();
  if (!f || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return false;
  if (e.key.length !== 1 && e.key !== "Backspace") return false;
  const target = (e.composedPath?.()[0] ?? e.target) as Element | null;
  if (target === f || isField(target)) return false;
  handled.add(e);
  giveBack(f);
  // In the board's own document the browser types the key into the field it
  // now has focus. From a screen's document it won't cross over, so type it.
  if ((target as Node | null)?.ownerDocument !== f.ownerDocument) {
    e.preventDefault();
    if (e.key === "Backspace") f.ownerDocument.execCommand("delete");
    else f.ownerDocument.execCommand("insertText", false, e.key);
  }
  return true;
}

export function useKeepFieldFocus() {
  // A layout effect, so this key listener is on the window before the board's
  // own (CursorChat's are passive effects in a child, the board's too).
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key === "Escape") {
        held = null;
        return;
      }
      if (reclaimKey(e)) e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    const leave = (e: Event) => {
      if (held && !held.contains(e.target as Node)) held = null;
    };
    const onIn = (e: FocusEvent) => {
      if (isField(e.target)) held = e.target;
    };
    const onSel = () => {
      const f = held;
      if (f && document.activeElement === f && hasCaret(f)) caret = [f.selectionStart ?? 0, f.selectionEnd ?? 0];
    };
    const onOut = (e: FocusEvent) => {
      if (e.target !== held || e.relatedTarget) return;
      // Where focus went is settled by the next task.
      window.setTimeout(() => {
        const f = holder();
        if (!f || document.activeElement === f) return;
        const now = document.activeElement;
        if (now && now !== document.body && now.tagName !== "IFRAME") return;
        giveBack(f);
      }, 0);
    };

    // Presses and keys inside a screen's own document: a press there is the
    // reviewer leaving; a key there is checked like one on the board.
    const watched = new WeakSet<Document>();
    const frameKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" || e.key === "Escape") return;
      if (reclaimKey(e)) e.stopImmediatePropagation();
    };
    const watch = (frame: HTMLIFrameElement) => {
      try {
        const doc = frame.contentDocument;
        if (!doc || watched.has(doc)) return;
        watched.add(doc);
        doc.addEventListener("pointerdown", leave, true);
        doc.addEventListener("keydown", frameKey, true);
      } catch {
        /* cross-origin: it can't take focus by script either */
      }
    };
    const onLoad = (e: Event) => {
      if ((e.target as Element | null)?.tagName === "IFRAME") watch(e.target as HTMLIFrameElement);
    };
    document.querySelectorAll("iframe").forEach(watch);

    window.addEventListener("pointerdown", leave, true);
    document.addEventListener("focusin", onIn, true);
    document.addEventListener("focusout", onOut, true);
    document.addEventListener("selectionchange", onSel);
    document.addEventListener("load", onLoad, true);
    return () => {
      window.removeEventListener("pointerdown", leave, true);
      document.removeEventListener("focusin", onIn, true);
      document.removeEventListener("focusout", onOut, true);
      document.removeEventListener("selectionchange", onSel);
      document.removeEventListener("load", onLoad, true);
    };
  }, []);
}
