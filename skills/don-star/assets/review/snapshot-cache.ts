// Preview cache + frame boot queue for the review canvas.
//
// The zoomed-out canvas was mounting every visible frame as a live iframe —
// a 71-app boot storm the browser throttles into "some frames never load",
// and scaled-iframe compositing that makes panning crawl. Instead: frames
// boot live a FEW AT A TIME (the queue), each captures itself once as it
// becomes ready (see src/review-capture.ts — the app rasterizes its own
// document, so fidelity is exact), and the canvas renders the cached bitmap
// whenever it doesn't strictly need the live page.
//
// Captures PERSIST across reloads (snapshot-store.ts, 2026-08-04). They used
// to live only in this module's Map, which meant every board load re-booted
// every screen on every page — ~140 app boots to look at a canvas, and the
// same again on the next reload. Each entry is stamped with the content
// version of the route it shows (screen-versions.ts), so:
//
//   • unchanged screen  → painted from disk, no boot at all
//   • changed screen    → its old picture paints marked Outdated until someone
//                         captures it again (slides, Go live, Capture missing
//                         previews); the canvas itself never boots
//   • no manifest       → persistence off entirely, session-only as before
//
// This is not the committed-PNG road the author ruled out: nothing lands in git,
// entries invalidate themselves against the source that renders them, and any
// frame the reviewer actually works in is still the live page.

import { loadScreenVersions, subscribeVersions } from "./screen-versions";
import { rankedGate, type GateSlot, type Rank } from "./ranked-gate";
import { fetchShot, forgetShotIndex, loadShotIndex, serverHasShot, serverOutdatedVersion } from "./shot-store";
import { clearShots, deleteShots, loadAllMeta, readShot, readThumb, writeShot, writeThumb, type ShotMeta } from "./snapshot-store";
import { shrink } from "./thumb-cut";

/** A capture older than this is dropped even when its code hasn't changed —
 *  a few screens render relative dates (the scheduler's day strip), and a
 *  week-old picture of "next Tuesday" is a lie no hash can catch. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Disk budget. ~140 frames of WebP land well under this; the oldest go first. */
const MAX_BYTES = 120 * 1024 * 1024;

/** Hot layer: key → object URL for blobs already in memory this session. */
const urls = new Map<string, string>();
/** Same for thumbnails: key → the width it was cut at and its object URL. */
const thumbUrls = new Map<string, { w: number; url: string }>();
/** What exists on disk (and what was captured this session), without the blobs. */
const index = new Map<string, ShotMeta>();
let persist = false;

// --- change notification ------------------------------------------------------
// Frames subscribe so a hydration, an eviction, or a dev-time version change
// re-runs their "do I have a usable bitmap?" question.

let epoch = 0;
const listeners = new Set<() => void>();

export function snapshotEpoch(): number {
  return epoch;
}

export function subscribeSnapshots(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function bump(): void {
  epoch++;
  for (const l of listeners) l();
}

/** Cache key: what page is loaded (src+seed hash ride in liveSrc) × the
 *  viewport it renders at. */
export function snapshotKey(liveSrc: string, viewportW: number): string {
  return `${viewportW}:${liveSrc}`;
}

/** The liveSrc a key was built from — the viewport prefix is numeric, so the
 *  first colon is always the separator. */
function srcOfKey(key: string): string {
  return key.slice(key.indexOf(":") + 1);
}

/** The viewport width a key was built at (the other half of snapshotKey). */
function viewportOfKey(key: string): number {
  return Number(key.slice(0, key.indexOf(":")));
}

function forget(keys: string[]): void {
  for (const k of keys) {
    const url = urls.get(k);
    if (url) URL.revokeObjectURL(url);
    urls.delete(k);
    const thumb = thumbUrls.get(k);
    if (thumb) URL.revokeObjectURL(thumb.url);
    thumbUrls.delete(k);
    index.delete(k);
  }
  if (persist) void deleteShots(keys);
}

/** Drops everything that has aged out, then trims the oldest until the store
 *  fits its budget. A capture whose route version moved on is KEPT: it is the
 *  frame's Outdated picture until a current one replaces it (outdatedVersion),
 *  since the canvas no longer boots a changed screen to re-shoot it. */
function prune(): number {
  const now = Date.now();
  const stale: string[] = [];
  for (const [key, meta] of index) if (now - meta.capturedAt > MAX_AGE_MS) stale.push(key);
  forget(stale);

  let total = 0;
  for (const m of index.values()) total += m.bytes;
  if (total > MAX_BYTES) {
    const oldest = [...index.values()].sort((a, b) => a.capturedAt - b.capturedAt);
    const over: string[] = [];
    for (const m of oldest) {
      if (total <= MAX_BYTES) break;
      total -= m.bytes;
      over.push(m.key);
    }
    forget(over);
  }
  return stale.length;
}

let inited: Promise<void> | null = null;
let initialized = false;

/** Loads the version manifest and the on-disk index, drops what no longer
 *  applies, and wakes every mounted frame. Idempotent. */
export function initSnapshots(): Promise<void> {
  inited ??= (async () => {
    // Both indexes before any frame decides whether to boot: the version
    // manifest says what a valid shot would be called, the shot index says
    // which ones the server holds. Asking later is the storm this replaces.
    const [ok] = await Promise.all([loadScreenVersions(), loadShotIndex()]);
    persist = ok;
    if (persist) {
      for (const meta of await loadAllMeta()) index.set(meta.key, meta);
      prune();
      subscribeVersions(() => {
        prune();
        bump();
      });
    }
    initialized = true;
    bump();
  })();
  return inited;
}

/** True once initSnapshots() has settled. Frames hold their boots until then:
 *  booting before the disk index is read is exactly the storm this replaces. */
export function snapshotsInited(): boolean {
  return initialized;
}

/** Awaitable form, for the background warmer. */
export function snapshotsReady(): Promise<void> {
  return initSnapshots();
}

/** In-memory object URL, if this session already has one. Sync — render path. */
export function getSnapshot(key: string): string | undefined {
  return urls.get(key);
}

/** Whether a usable capture exists for this key at this version — in memory, on
 *  disk, or on the server. `version` null (no manifest) falls back to memory
 *  only.
 *
 *  Sync on purpose: every frame asks this while rendering to decide whether to
 *  boot an app, so the server tier is answered from the index loaded up front
 *  (shot-store.ts), never from a request. */
export function isFresh(key: string, version: string | null): boolean {
  return localFresh(key, version) || serverHasShot(srcOfKey(key), viewportOfKey(key), version);
}

/** No current capture, but an older one this frame can paint marked Outdated:
 *  this browser's own last capture of it, else main's shot from the server.
 *  The version that picture was taken at, or null. Sync — render path. */
export function outdatedVersion(key: string, current: string | null): string | null {
  if (current === null) return null;
  const meta = index.get(key);
  if (meta && meta.version !== current && Date.now() - meta.capturedAt <= MAX_AGE_MS && (persist || urls.has(key)))
    return meta.version;
  return serverOutdatedVersion(srcOfKey(key), viewportOfKey(key), current);
}

/** Tiers 1 and 2 — this browser's own copy, in memory or on disk. */
function localFresh(key: string, version: string | null): boolean {
  const meta = index.get(key);
  if (!meta) return false;
  if (Date.now() - meta.capturedAt > MAX_AGE_MS) return false;
  if (version === null) return urls.has(key);
  if (meta.version !== version) return false;
  return urls.has(key) || persist;
}

// Before the capture waited for lazy pages, a frame could keep a
// picture of a page still loading: white, maybe the viewer pill, and current, so
// it never healed. A local shot from before then is looked at once per session
// as it is read; a blank one is dropped and the frame shoots again.
const BLANK_CHECK_SINCE = Date.parse("2026-10-22T18:00:00Z");
const blankChecked = new Set<string>();

function needsBlankCheck(key: string): boolean {
  const meta = index.get(key);
  return !!meta && meta.capturedAt < BLANK_CHECK_SINCE && !blankChecked.has(key);
}

async function suspectBlank(key: string, blob: Blob): Promise<boolean> {
  if (!needsBlankCheck(key)) return false;
  blankChecked.add(key);
  return isFlat(blob);
}

/** Brings a persisted capture into memory. Resolves undefined when there isn't
 *  a usable one — the caller boots the live page instead. */
export async function hydrateSnapshot(key: string, version: string | null, rank?: Rank): Promise<string | undefined> {
  const mem = urls.get(key);
  if (mem) return isFresh(key, version) ? mem : undefined;

  if (localFresh(key, version) && persist) {
    const blob = await readShot(key);
    if (blob && (await suspectBlank(key, blob))) {
      forget([key]);
      bump();
      return undefined;
    }
    if (blob) {
      const url = URL.createObjectURL(blob);
      urls.set(key, url);
      return url;
    }
    // Index said yes, disk said no (a partial write, or storage evicted the
    // blob store): forget it, then fall through to the server.
    forget([key]);
    bump();
  }

  // Server tier. What comes back is remembered like any other capture, so the
  // next load of this board reads it off disk and never touches the network —
  // the shot is fetched once per browser, not once per session.
  //
  // Rate-limited because a board page mounts every one of its ~180 frames at
  // once, and each asks straight away. These are small CDN objects, so the
  // limit is about arrival ORDER, not load: unbounded, the last screen's bytes
  // compete with the first screen's, and the canvas fills in at random.
  if (!serverHasShot(srcOfKey(key), viewportOfKey(key), version)) return undefined;
  return fetches.run(async () => {
    const shot = await fetchShot(srcOfKey(key), viewportOfKey(key), version);
    return shot ? remember(key, shot, version) : undefined;
  }, rank);
}

// --- thumbnails -----------------------------------------------------------------
// A shot is 1.5× its viewport: 2160px wide for a desktop screen. Zoomed out, a
// frame is a couple of hundred pixels across, yet the browser still decodes and
// holds every full-size bitmap: ~10 MB of pixels each, gigabytes for a big page.
// The canvas paints a small copy instead, cut once per shot in this browser and
// kept beside it on disk. Full size comes back only when zoomed in.

/** Thumbnail width per board unit of frame width: a frame stays sharp on a 2×
 *  screen up to a zoom of THUMB_FACTOR / 2 (app.tsx switches to the full shot
 *  above that). 0.6 × a 960-unit frame = 576px. */
export const THUMB_FACTOR = 0.6;
/** Canvas zoom below which frames paint the thumbnail, above it the full shot. */
export const THUMB_SCALE = THUMB_FACTOR / 2;

/** In-memory thumbnail at this width, if this session already cut one. */
export function getThumb(key: string, w: number): string | undefined {
  const t = thumbUrls.get(key);
  return t && t.w === w ? t.url : undefined;
}

/** Brings a thumbnail into memory: off disk when one was cut from this exact
 *  shot at this width, else the full shot (memory, disk or the server, as
 *  hydrateSnapshot finds it) while a thumb is cut from it, handed to `onThumb`
 *  when done. Undefined when there's no shot. */
export async function hydrateThumb(
  key: string,
  version: string | null,
  w: number,
  rank?: Rank,
  onThumb?: (url: string) => void,
): Promise<string | undefined> {
  const mem = getThumb(key, w);
  if (mem) return isFresh(key, version) ? mem : undefined;
  if (!isFresh(key, version)) return undefined;

  // A thumb cut from a shot that may be blank waits for the shot's own check.
  if (persist && version !== null && needsBlankCheck(key) && !(await hydrateSnapshot(key, version, rank))) return undefined;
  // A thumb is only ever cut from a shot this browser keeps, so with no local
  // shot there's no thumb to look for: straight to the download.
  if (persist && version !== null && localFresh(key, version)) {
    const stored = await readThumb(key);
    if (stored && stored.version === version && stored.w === w) return keepThumb(key, w, stored.blob);
  }

  const full = await hydrateSnapshot(key, version, rank);
  if (!full) return undefined;
  // The full shot paints now and the thumb is cut behind it, handed only to
  // the frames waiting on it: waiting for the cut made a cold zoomed-out page
  // slower than painting full shots did, and a board-wide bump per cut made
  // every frame re-hydrate 98 times.
  const job = `${key}|${w}`;
  const waiting = cutting.get(job);
  if (waiting) {
    if (onThumb) waiting.add(onThumb);
    return full;
  }
  const listeners = new Set<(url: string) => void>(onThumb ? [onThumb] : []);
  cutting.set(job, listeners);
  void cuts
    .run(() => whenIdle().then(() => cutThumb(full, w)), rank)
    .then((blob) => {
      cutting.delete(job);
      if (!blob) return; // couldn't cut one (old browser): the full shot keeps painting
      if (persist && version !== null) void writeThumb(key, { version, w, blob });
      const url = keepThumb(key, w, blob);
      for (const fn of listeners) fn(url);
    });
  return full;
}

/** Cuts wait for an idle main thread, so they never compete with the
 *  downloads and paints of a page still filling in. */
function whenIdle(): Promise<void> {
  return new Promise((done) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => done(), { timeout: 4000 });
    else setTimeout(done, 200);
  });
}

/** Thumbs being cut, as key|width → who to hand each one to when it's done. */
const cutting = new Map<string, Set<(url: string) => void>>();

function keepThumb(key: string, w: number, blob: Blob): string {
  const prev = thumbUrls.get(key);
  if (prev) URL.revokeObjectURL(prev.url);
  const url = URL.createObjectURL(blob);
  thumbUrls.set(key, { w, url });
  return url;
}

async function cutThumb(srcUrl: string, w: number): Promise<Blob | null> {
  try {
    const src = await (await fetch(srcUrl)).blob();
    return (await inWorker(src, w)) ?? (worker === false ? shrink(src, w) : null);
  } catch {
    return null;
  }
}

/** The cutter worker (thumb-worker.ts): null until first asked, false if it
 *  can't start, which sends cuts back to this thread. */
let worker: Worker | null | false = null;
let jobId = 0;
const jobs = new Map<number, (blob: Blob | null) => void>();

function inWorker(blob: Blob, w: number): Promise<Blob | null> {
  if (worker === null) {
    try {
      worker = new Worker(new URL("./thumb-worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (e: MessageEvent<{ id: number; blob: Blob | null }>) => {
        jobs.get(e.data.id)?.(e.data.blob);
        jobs.delete(e.data.id);
      };
      worker.onerror = () => {
        worker = false;
        for (const done of jobs.values()) done(null);
        jobs.clear();
      };
    } catch {
      worker = false;
    }
  }
  if (!worker) return Promise.resolve(null);
  const id = ++jobId;
  const w2 = worker;
  return new Promise((done) => {
    jobs.set(id, done);
    w2.postMessage({ id, blob, w });
  });
}

/** Cutting decodes a full-size shot: a few at a time, or a cold page of 180
 *  frames decodes 180 large bitmaps at once and the canvas stalls. Nearest
 *  frame first (ranked-gate.ts). */
const cuts = rankedGate(4);

/** Bounded-concurrency gate for shot downloads (see above). Higher than the
 *  boot queue's 12 — a download is a CDN round-trip, not an app boot. Nearest
 *  frame first, so the canvas fills in from where the reviewer is looking. */
const fetches = rankedGate(24);

/** Pruning walks the whole index and route-matches every key, so it must not
 *  run once per write: hydrating a 180-screen board from the server writes 180
 *  entries in a burst, and a prune each would be ~1.5M regex tests of pure
 *  jank. Coalesced to one pass after the burst settles. */
let pruneTimer = 0;
function pruneSoon(): void {
  if (pruneTimer) return;
  pruneTimer = window.setTimeout(() => {
    pruneTimer = 0;
    prune();
  }, 1000);
}

// --- shoot next -----------------------------------------------------------------
// A screen the reviewer just had open on the slides stage, left before its
// picture landed (the stage shoots ~1s after the page settles). Back on the
// canvas it is the frame they are looking at, so it shoots first instead of
// waiting its turn behind the rest of the page, and the other background
// captures stand aside until it lands: they all share the board's one thread
//. A mark lapses on its own, so a screen that never comes back
// into view can't hold the rest of the board.

const WANT_MS = 25000;
const wanted = new Map<string, number>();

export function wantShot(key: string): void {
  if (isWanted(key)) return;
  wanted.set(key, Date.now());
  bump();
  window.setTimeout(bump, WANT_MS + 50);
}

export function isWanted(key: string): boolean {
  const at = wanted.get(key);
  return at !== undefined && Date.now() - at < WANT_MS;
}

/** Some screen is owed its shot first: the rest of the canvas waits. */
export function shotWanted(): boolean {
  for (const key of wanted.keys()) if (isWanted(key)) return true;
  return false;
}

export function unwantShot(key: string): void {
  if (wanted.delete(key)) bump();
}

function remember(key: string, blob: Blob, version: string | null): string {
  if (wanted.delete(key)) bump();
  const prev = urls.get(key);
  if (prev) URL.revokeObjectURL(prev);
  const url = URL.createObjectURL(blob);
  urls.set(key, url);
  const meta: ShotMeta = { key, version: version ?? "", capturedAt: Date.now(), bytes: blob.size };
  index.set(key, meta);
  if (persist && version !== null) void writeShot(meta, blob).then(pruneSoon);
  return url;
}

/** The raw protocol call: ask a framed app to rasterize itself and resolve the
 *  bitmap it sends back (src/review-capture.ts). Null on timeout or failure.
 *  Nothing is cached here — the preview path caches through captureFrame
 *  below, the PNG export (export-png.ts) deliberately does not, since its
 *  shots are lossless, 2× the scale, and headed straight out of the browser. */
export function requestCapture(
  iframe: HTMLIFrameElement,
  opts: { tag?: string; pixelRatio?: number; format?: "image/webp" | "image/png"; timeoutMs?: number } = {},
): Promise<Blob | null> {
  const win = iframe.contentWindow;
  if (!win) return Promise.resolve(null);
  const id = `${opts.tag ?? "shot"}#${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", onMsg);
      resolve(null);
    }, opts.timeoutMs ?? 15000);
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; id?: string; blob?: Blob | null } | null;
      if (!d || d.type !== "rv-capture-done" || d.id !== id) return;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      resolve(d.blob instanceof Blob ? d.blob : null);
    };
    window.addEventListener("message", onMsg);
    win.postMessage(
      {
        type: "rv-capture",
        id,
        pixelRatio: opts.pixelRatio ?? CAPTURE_PIXEL_RATIO,
        format: opts.format ?? "image/webp",
      },
      window.location.origin,
    );
  });
}

/** Capture into the preview cache; resolves the cached object URL. Null on
 *  timeout/failure (the caller keeps the live iframe up instead). */
export function captureFrame(
  iframe: HTMLIFrameElement,
  key: string,
  version: string | null,
  timeoutMs = 15000,
): Promise<string | null> {
  // A page still behind its lazy chunk 900ms after load rasterizes as one flat colour, and
  // a cached white frame never heals (its version hash is "fresh"). A flat shot is retried
  // while the page finishes, and never cached: null keeps the live iframe up instead.
  const attempt = (left: number): Promise<string | null> =>
    requestCapture(iframe, { tag: key, timeoutMs }).then(async (blob) => {
      if (!blob) return null;
      if (!(await isFlat(blob))) return remember(key, blob, version);
      if (left <= 0 || !iframe.isConnected) return null;
      await new Promise((r) => window.setTimeout(r, 1500));
      return attempt(left - 1);
    });
  return attempt(3);
}

/** True when the shot is (nearly) one colour: nothing had painted. "Nearly",
 *  because the viewer pill mounts on its own and can land before the page does:
 *  a white page with only the pill on it is still a blank page. */
async function isFlat(blob: Blob): Promise<boolean> {
  try {
    const bmp = await createImageBitmap(blob, { resizeWidth: 64, resizeHeight: 40, resizeQuality: "low" });
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 40;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const d = ctx.getImageData(0, 0, 64, 40).data;
    let differ = 0;
    for (let i = 4; i < d.length; i += 4)
      if (Math.abs(d[i] - d[0]) > 6 || Math.abs(d[i + 1] - d[1]) > 6 || Math.abs(d[i + 2] - d[2]) > 6) differ++;
    return differ / (d.length / 4) < BLANK_SHARE;
  } catch {
    return false;
  }
}

/** Under this share of pixels off the page's background, a shot is blank. The
 *  pill is about 1% of a phone frame; the sparsest real screen is several. */
const BLANK_SHARE = 0.02;

/** Captured above the canvas's own scale so a bitmap still reads when the
 *  board is zoomed in near 100% (see LIVE_SCALE in app.tsx). */
export const CAPTURE_PIXEL_RATIO = 1.5;

/** "Refresh previews": throw this browser's copies away and read the server's
 *  index again, so every picture comes back from the shared shots and the board
 *  menu can capture what's still missing. The escape hatch for a local capture
 *  the version hash can't see is wrong (a page caught mid-transition). A WRONG
 *  server shot is fixed in CI instead (SHOTS_GENERATION).
 *
 *  It used to forget the server index for the session too, so the board would
 *  re-shoot everything itself; the canvas no longer boots apps on its own, so
 *  that would leave every frame blank. */
export async function clearSnapshots(): Promise<void> {
  forget([...index.keys()]);
  forgetShotIndex();
  if (persist) await clearShots();
  await loadShotIndex();
  bump();
}

// --- boot queue ---------------------------------------------------------------
// Bounded concurrency for background frame boots. Live-on-purpose frames
// (zoomed in, slides stage) bypass the queue; only capture-warming boots wait.

// 12 parallel boots (the reviewer, 2026-07-21: regenerate thumbnails in parallel, not
// sequentially) — high enough that a 24-frame page fills in two waves, low
// enough that the browser doesn't starve the frames it's already painting.
const boots = rankedGate(12);

/** One release() covers every path: while still queued it withdraws the
 *  request; once granted it frees the slot. Safe to call twice.
 *
 *  `priority` jumps the queue. `true` is reserved for boots the reviewer ASKED
 *  for — a PNG export off a cold board would otherwise sit behind a 50-screen
 *  sweep, doing nothing visible for a minute. A rank (ranked-gate.ts) orders
 *  background captures nearest frame first. A jumper still waits for one boot
 *  to finish; it never widens the concurrency the cap exists to hold. */
export function acquireBootSlot(priority: boolean | Rank = false): GateSlot {
  return boots.acquire(priority === true ? () => -Infinity : priority === false ? undefined : priority);
}
