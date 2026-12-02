/*
  FEATURE FLAGS FOR THE REVIEW CANVAS: the team switches a feature off and sees how the app
  looks and flows without it. Nothing here is a product setting: with every flag on, every
  screen is exactly what it was. The flags themselves are the project's, in
  src/review-options.ts (FLAGS); this module is the machinery.

  THE FLAGS ARE THE VIEWER'S SETTING. One OFF list per browser, in localStorage, read by every
  top-level page and every tab, live across tabs, switched on the board's Features pill and the
  live pages' viewer control. `?off=a,b` on a URL is a link that SETS it: a top-level page
  opened on one (a Share link, a frame's link-out) writes the list into the setting; a reload
  or back/forward onto that URL does not, so an old address can never undo a switch made since.

  STICKY FLAGS (`STICKY_OFF`): once a viewer has one off, an ordinary link never turns it back
  on. Two things do: the viewer's own switch, and a link that forces it, `?on=<flag>`. Every
  pinned link names it (review/link.ts `pinOff`). The sign-in gate's reload counts as an
  arrival (`GATE_ARRIVAL`), so a link opened by someone not yet signed in still lands.

  ONE FLAG CAN BE SET PER PERSON (`ASSIGNABLE_FLAG`). An admin sets it On or Off per address,
  per domain, or for everyone on Manage access → Users (supabase/viewer-looks.sql). The app
  reads it once per load (auth/assigned-look.ts; the sign-in gate reads it before its reload,
  so a first visit paints right) and, when it differs from the one last read, writes it into
  the setting (`adoptLook`). From then on links cannot move that flag for that viewer, `?on=`
  included: the same link shows each person their own. Their own switch still works, and
  holds until an admin changes it again.

  A FRAMED DOCUMENT (a board iframe) never reads or writes the setting: the board decides what
  each frame shows by writing `off=` into its src, and the frame keeps that list for its whole
  life, so taps inside a slide keep the flags. A frame whose src names nothing is all on.

  OPT-IN FLAGS (`OPT_IN`) are off until someone names them: a flag added later would otherwise
  come on by itself in every saved list and every old link. They turn on only by the viewer's
  own switch or `?on=<flag>`, and the viewer's yes is saved under its own key.

  USING A FLAG IN THE APP: one entry in FLAGS, then wrap its UI in <Feature flag="…"> (or read
  `useFeature("…")`), mark the screens that exist only for it with `requires` (review/model.ts),
  and list it on the board's project (`flags`) so the board's Features pill shows it.
*/
import { useSyncExternalStore, type ReactNode } from "react";
import { ASSIGNABLE_FLAG, FLAGS as PROJECT_FLAGS, OPT_IN as PROJECT_OPT_IN, STICKY_OFF as PROJECT_STICKY } from "./review-options";

export type FlagKey = string;

export type FlagDef = {
  key: FlagKey;
  label: string;
  description: string;
  /** On for a viewer who has never switched it. */
  default: boolean;
};

export const FLAGS: readonly FlagDef[] = PROJECT_FLAGS;

/** The query param that carries the OFF list. */
export const OFF_PARAM = "off";
/** The query param a link FORCES sticky or opt-in flags on with (`?on=<flag>`). */
export const ON_PARAM = "on";
/** localStorage: the viewer's setting, the OFF list serialized (absent = the defaults; an
 *  empty string = all on). Bump the suffix to make every viewer start over on new defaults. */
const OFF_KEY = "rv-flags-off-v1";
/** localStorage: the opt-in flags this viewer turned on. */
const OPT_IN_KEY = "rv-flags-opted-in";

export type OffSet = ReadonlySet<FlagKey>;
export const NONE: OffSet = new Set<FlagKey>();

const KEYS = new Set<string>(FLAGS.map((f) => f.key));

/** The OFF list of a viewer who has never switched anything. */
export const DEFAULT_OFF: OffSet = new Set(FLAGS.filter((f) => !f.default).map((f) => f.key));

export const OPT_IN: readonly FlagKey[] = PROJECT_OPT_IN.filter((k) => KEYS.has(k));
export const STICKY_OFF: readonly FlagKey[] = PROJECT_STICKY.filter((k) => KEYS.has(k));

/** The set with each opt-in flag off unless `on` names it. */
export function optInOff(off: ReadonlySet<FlagKey>, on: string): Set<FlagKey> {
  const next = new Set(off);
  const named = parseOff(on);
  for (const k of OPT_IN) {
    if (named.has(k)) next.delete(k);
    else next.add(k);
  }
  return next;
}

/** `?off=` value → the set of flags that are off. Unknown keys are dropped. */
export function parseOff(value: string | null | undefined): Set<FlagKey> {
  const out = new Set<FlagKey>();
  if (!value) return out;
  for (const k of value.split(",")) {
    const key = k.trim();
    if (KEYS.has(key)) out.add(key);
  }
  return out;
}

/** The set → the `?off=` value, in registry order so two equal sets print the same. */
export function serializeOff(off: OffSet): string {
  return FLAGS.filter((f) => off.has(f.key))
    .map((f) => f.key)
    .join(",");
}

/** A frame or prototype src carrying the OFF list, before any `#` hash. Unchanged when
 *  nothing is off, so an all-on src (and its cached preview) is exactly the authored one. */
export function withOff(src: string, off: OffSet): string {
  if (off.size === 0) return src;
  const hashAt = src.indexOf("#");
  const base = hashAt === -1 ? src : src.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : src.slice(hashAt);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${OFF_PARAM}=${serializeOff(off)}${hash}`;
}

/** The first flag in `requires` that is off, or null when the screen is on. */
export function offFlag(off: OffSet, requires: readonly FlagKey[] | undefined): FlagKey | null {
  if (!requires) return null;
  for (const f of FLAGS) if (off.has(f.key) && requires.includes(f.key)) return f.key;
  return null;
}

export function flagLabel(key: FlagKey): string {
  return FLAGS.find((f) => f.key === key)?.label ?? key;
}

/** The OFF list a URL names, normalized, or null when the URL says nothing about flags. */
export function urlOff(search: string): string | null {
  const params = new URLSearchParams(search);
  return params.has(OFF_PARAM) ? serializeOff(parseOff(params.get(OFF_PARAM))) : null;
}

/** The `off=` a link or address bar WRITES: the set minus the sticky and opt-in flags, which a
 *  URL names with `on=` instead. */
export function writtenOff(off: OffSet): string {
  return serializeOff(new Set([...off].filter((k) => !STICKY_OFF.includes(k) && !OPT_IN.includes(k))));
}

/** The sticky and opt-in flags a URL forces on (`?on=`), serialized, or null when it names none. */
export function urlOn(search: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has(ON_PARAM)) return null;
  const on = parseOff(params.get(ON_PARAM));
  return serializeOff(new Set([...STICKY_OFF, ...OPT_IN].filter((k) => on.has(k))));
}

/** The list a link writes into the setting: its own, plus every sticky flag the setting
 *  already has off, minus every sticky flag the link forces on. `held`: the viewer has the
 *  assignable flag set for them, so it keeps the setting's state whatever the link says. */
export function linkOff(link: string, stored: string, on = "", held = false): string {
  const off = parseOff(link);
  const had = parseOff(stored);
  const forced = parseOff(on);
  for (const k of STICKY_OFF) {
    if (held && k === ASSIGNABLE_FLAG) {
      if (had.has(k)) off.add(k);
      else off.delete(k);
    } else if (forced.has(k)) off.delete(k);
    else if (had.has(k)) off.add(k);
  }
  for (const k of OPT_IN) {
    if (forced.has(k)) off.delete(k);
    else if (had.has(k)) off.add(k);
  }
  return serializeOff(off);
}

/** The assignable flag as an admin set it for one viewer. */
export type AssignedLook = "off" | "on";

export function parseLook(value: unknown): AssignedLook | null {
  return value === "off" || value === "on" ? value : null;
}

/** The setting after a newly read assignment: the assignable flag off or on, the rest untouched. */
export function lookOff(stored: string, look: AssignedLook | null): string {
  if (!look || !ASSIGNABLE_FLAG) return stored;
  const off = parseOff(stored);
  if (look === "off") off.add(ASSIGNABLE_FLAG);
  else off.delete(ASSIGNABLE_FLAG);
  return serializeOff(off);
}

// --- the setting ------------------------------------------------------------------------

let cache: string | null = null;
const listeners = new Set<() => void>();

function load(): string {
  try {
    const raw = localStorage.getItem(OFF_KEY);
    return serializeOff(optInOff(raw === null ? DEFAULT_OFF : parseOff(raw), localStorage.getItem(OPT_IN_KEY) ?? ""));
  } catch {
    return serializeOff(DEFAULT_OFF);
  }
}

/** The setting, serialized. Kept in memory too, so a browser that blocks storage still
 *  switches for as long as the page is open. */
function storedOff(): string {
  if (cache === null) cache = load();
  return cache;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  /* Another tab switched a flag: this one follows. */
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== OFF_KEY) return;
    cache = load();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Switch flags for this viewer: every page, every tab, the next visit. */
export function setOffFlags(off: OffSet): void {
  const value = serializeOff(off);
  cache = value;
  try {
    localStorage.setItem(OPT_IN_KEY, OPT_IN.filter((k) => !off.has(k)).join(","));
    /* Stored even when empty: an empty list is "all on", absence is "the defaults". */
    localStorage.setItem(OFF_KEY, value);
  } catch {
    /* storage blocked: the setting lasts as long as this page */
  }
  for (const l of listeners) l();
}

/** localStorage: the assignment an admin made for this viewer, as last read (absent = none). */
const LOOK_KEY = "rv-flags-assigned";

function readLook(): AssignedLook | null {
  try {
    return parseLook(localStorage.getItem(LOOK_KEY));
  } catch {
    return null;
  }
}

/** True while this viewer has the assignable flag set for them: links then leave it alone. */
export function lookHeld(): boolean {
  return readLook() !== null;
}

/** The assignment just read from the database for this viewer. Written into the setting only
 *  when it differs from the one read last time, so the viewer's own switch holds until an admin
 *  changes it again. */
export function adoptLook(look: AssignedLook | null): void {
  if (look === readLook()) return;
  try {
    if (look) localStorage.setItem(LOOK_KEY, look);
    else localStorage.removeItem(LOOK_KEY);
  } catch {
    /* storage blocked: applied for this page only */
  }
  if (look) setOffFlags(parseOff(lookOff(storedOff(), look)));
}

/** localStorage: the default for everyone, as last read (absent = none). */
const DEFAULT_LOOK_KEY = "rv-flags-assigned-default";

/** The default an admin set for everyone, just read. Like a person's own (`adoptLook`) it is
 *  written into the setting only when it changed, and a viewer with their own keeps it. */
export function adoptDefaultLook(look: AssignedLook | null): void {
  try {
    if (look === parseLook(localStorage.getItem(DEFAULT_LOOK_KEY))) return;
    if (look) localStorage.setItem(DEFAULT_LOOK_KEY, look);
    else localStorage.removeItem(DEFAULT_LOOK_KEY);
  } catch {
    /* storage blocked: applied for this page only */
  }
  if (look && !lookHeld()) setOffFlags(parseOff(lookOff(storedOff(), look)));
}

/** True inside a board iframe. The switches hide there: the board owns what a frame shows. */
export function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/** The sign-in gate's page (middleware.ts) marks this tab just before it reloads into the app:
 *  that reload is the link's first real opening. Read once per document, then cleared. */
const GATE_ARRIVAL = (() => {
  try {
    if (typeof sessionStorage === "undefined" || sessionStorage.getItem("gate-arrived") === null) return false;
    sessionStorage.removeItem("gate-arrived");
    return true;
  } catch {
    return false;
  }
})();

/** The assignment the sign-in gate read before its reload, adopted before the first paint. */
(() => {
  try {
    if (typeof sessionStorage === "undefined" || isFramed()) return;
    const look = sessionStorage.getItem("gate-look");
    const fallback = sessionStorage.getItem("gate-default-look");
    sessionStorage.removeItem("gate-look");
    sessionStorage.removeItem("gate-default-look");
    if (look !== null) adoptLook(parseLook(look));
    /* After the person's own, so their own outranks the default. */
    if (fallback !== null) adoptDefaultLook(parseLook(fallback));
  } catch {
    /* storage blocked: auth/assigned-look.ts catches up after the first paint */
  }
})();

/** Opened on this URL just now (a link, a typed address, or the sign-in gate's reload into it),
 *  not a reload or back/forward. */
export function openedFresh(): boolean {
  if (GATE_ARRIVAL) return true;
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return !nav || (nav.type !== "reload" && nav.type !== "back_forward");
  } catch {
    return true;
  }
}

/* What this document shows, decided once at load. A frame keeps the list its src named for its
   whole life (in-app navigation drops the param; a new src is a new document). A top-level page
   opened fresh on a link writes the link's list into the setting before the first render. */
const FRAMED = typeof window !== "undefined" && isFramed();
const FRAME_OFF: OffSet = (() => {
  if (!FRAMED) return NONE;
  const search = window.location.search;
  return optInOff(parseOff(urlOff(search) ?? ""), urlOn(search) ?? "");
})();
if (typeof window !== "undefined" && !FRAMED) {
  const url = urlOff(window.location.search);
  const on = urlOn(window.location.search);
  if ((url !== null || on !== null) && openedFresh()) setOffFlags(parseOff(linkOff(url ?? storedOff(), storedOff(), on ?? "", lookHeld())));
}

// --- React -------------------------------------------------------------------------------

let shownCache: { key: string; set: OffSet } = { key: "", set: NONE };
function shownSet(): OffSet {
  const key = storedOff();
  if (key !== shownCache.key) shownCache = { key, set: parseOff(key) };
  return shownCache.set;
}

/** Every flag that is off in this document. */
export function useOffFlags(): OffSet {
  const top = useSyncExternalStore(subscribe, shownSet, () => DEFAULT_OFF);
  return FRAMED ? FRAME_OFF : top;
}

/** True when the feature is on. */
export function useFeature(key: FlagKey): boolean {
  return !useOffFlags().has(key);
}

/** Renders its children only while the flag is on; nothing at all when it is off, so the space
 *  closes up. */
export function Feature({ flag, children }: { flag: FlagKey; children: ReactNode }): ReactNode {
  return useFeature(flag) ? children : null;
}
