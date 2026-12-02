// A screen node on the board. Framed so a capture
// reads as a device screen, not a naked image: slim
// title header, then the content (image, live page, or live element), plus
// the per-screen sign-off bar docked above the frame.
//
// On the canvas a `url` screen is a PICTURE: its current shot (snapshot-cache.ts),
// small when zoomed out, full size when zoomed in, and none at all while it is
// off screen. The real page shows only where a reviewer asked for it: the slides
// stage (double-click a frame) or the header's Go live.
//
// The backup when the server has no picture (the screenshot job failed, is still
// running, or this branch's code differs from main's): an on-screen frame
// photographs itself, hidden under its placeholder, AUTO_CAPTURES at a time,
// nearest the middle of the window first. Outdated pictures are retaken the same
// way once zoomed in. A board of ~200 apps booting twelve at a time was the
// slowness, so this stays small and only touches what you can see.

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject } from "react";
import { seededSrc } from "../review-seed";
import { flagLabel, NONE, OFF_PARAM, parseOff, urlOff, withOff, type FlagKey, type OffSet } from "../review-flags";
import { flaggedSrc } from "./look";
import { OS_PARAM } from "../review-device";
import { Check, Link, OpenExternal } from "./icons";
import { deviceLabel, frameDevice, frameLink, type LinkDevice } from "./link";
import { distanceFromCenter, rankedGate } from "./ranked-gate";
import {
  acquireBootSlot,
  captureFrame,
  getSnapshot,
  getThumb,
  hydrateSnapshot,
  hydrateThumb,
  isFresh,
  isWanted,
  outdatedVersion,
  shotWanted,
  snapshotEpoch,
  snapshotKey,
  snapshotsInited,
  snapshotsReady,
  subscribeSnapshots,
  THUMB_FACTOR,
  unwantShot,
  wantShot,
} from "./snapshot-cache";
import { versionFor } from "./screen-versions";
import {
  assetUrl,
  LIVE_VIEWPORTS,
  SHOW_REVIEW_STATUS,
  relTime,
  STATUS_LABEL,
  type ReviewEntry,
  type ReviewStatus,
  type Screen,
  type ScreenSeed,
} from "./model";

export function statusClass(status: ReviewStatus | undefined): string {
  return `rv-s-${status ?? "none"}`;
}

/** "Signed off — the reviewer, 2h ago" for a set status with attribution; null when
 *  there's nothing to attribute (no status, or a pre-attribution entry). */
export function statusAttribution(entry: ReviewEntry | undefined): string | null {
  if (!entry?.status) return null;
  const who = entry.by?.trim();
  const when = entry.at ? relTime(entry.at) : null;
  if (!who && !when) return null;
  return `${STATUS_LABEL[entry.status]} — ${who || "someone"}${when ? `, ${when}` : ""}`;
}

/** Imperative scroll access into a frame's content (live page or tall image),
 *  so comment pins can anchor to page coordinates and threads can scroll the
 *  frame back to their pin. */
export type FrameScrollApi = {
  get: () => number;
  to: (y: number, smooth?: boolean) => void;
};

// One availability probe per session: the proxy either reaches the app's dev
// server or it doesn't. Probing per-frame would hammer a dead target.
let appProbe: Promise<boolean> | null = null;
function probeApp(src: string): Promise<boolean> {
  appProbe ??= fetch(src, { cache: "no-store" }).then(
    (r) => r.ok,
    () => false,
  );
  return appProbe;
}

/** Frames photographing themselves at once (the backup above). Each also holds a
 *  boot slot, so a running Capture missing previews sweep shares the same cap. */
const AUTO_CAPTURES = 3;
const autoCaptures = rankedGate(AUTO_CAPTURES);

/** A page that never becomes ready gives its slot back after this long, and the
 *  frame stops trying until its code changes. */
const CAPTURE_TIMEOUT_MS = 20000;

/** The board element of the frame showing `key` — how a background capture
 *  ranks itself by where that frame sits on screen. */
function frameEl(key: string): Element | null {
  return document.querySelector(`.rv-frame-live[data-snap-key="${CSS.escape(key)}"]`);
}

function LiveScreen({
  src,
  seed,
  title,
  live,
  detail = "full",
  forceLive,
  interactive,
  frameW,
  viewport,
  scrollApi,
  captureApi,
  onScrollChange,
  onLiveChange,
  onNavigate,
  onInteract,
}: {
  src: string;
  seed?: ScreenSeed;
  title: string;
  /** On screen (or near it). Off screen a frame holds no picture and no page. */
  live: boolean;
  /** Which picture the canvas paints: a small thumbnail when zoomed out, the
   *  full shot when zoomed in (thumbShot in snapshot-cache.ts). */
  detail?: "thumb" | "full";
  /** The reviewer asked THIS frame for the live page (the header's Go live).
   *  Zooming in no longer boots a frame whose capture is current — a canvas is
   *  for looking, and booting a lane of apps to look at them is the cost this
   *  cache exists to remove. */
  forceLive?: boolean;
  interactive: boolean;
  /** Frame width in board units — the iframe is laid out at `viewport` size
   *  and scaled by frameW/viewport.w, so the page renders its real
   *  desktop/mobile design instead of whatever breakpoint ~960px hits. */
  frameW: number;
  viewport: { w: number; h: number };
  scrollApi?: MutableRefObject<FrameScrollApi | null>;
  /** Handle on the booted iframe, for exporting THIS frame as the reviewer
   *  left it (review/export-png.ts). Null whenever no live page is mounted —
   *  the exporter falls back to a fresh offscreen boot. */
  captureApi?: MutableRefObject<HTMLIFrameElement | null>;
  onScrollChange?: (top: number) => void;
  onLiveChange?: (live: boolean) => void;
  /** Interactive frames only: reports the path+search the page inside
   *  navigates to, so the board can follow a walk (see app.tsx). */
  onNavigate?: (url: string) => void;
  /** Interactive frames only: a press or key inside the page, heard BEFORE the
   *  page acts on it, so the stage can note what it showed when the reviewer
   *  first touched it (src/review/where.ts). */
  onInteract?: () => void;
}) {
  // The seed rides in the frame's own URL, so seeded frames go live alongside
  // each other — no shared-storage race to dodge.
  const liveSrc = seededSrc(src, seed);
  const snapKey = snapshotKey(liveSrc, viewport.w);
  // Re-runs whenever a capture lands, a route's content version moves (dev
  // saves), or the reviewer clears previews.
  const epoch = useSyncExternalStore(subscribeSnapshots, snapshotEpoch);
  const version = versionFor(liveSrc);
  const inited = snapshotsInited();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const thumbW = Math.round(frameW * THUMB_FACTOR);
  const [snapUrl, setSnapUrl] = useState<string | undefined>(() =>
    !live ? undefined : detail === "thumb" ? getThumb(snapKey, thumbW) : getSnapshot(snapKey),
  );
  // A boot-queue grant for Go live.
  const [bootGranted, setBootGranted] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Where this frame sits relative to the middle of the window: every queue it
  // waits in (downloads, thumbnail cuts, captures) serves the nearest first.
  const rank = useCallback(() => distanceFromCenter(rootRef.current), []);
  // The capture that timed out, as key|version: not retried until the code moves.
  const [gaveUp, setGaveUp] = useState<string | null>(null);

  // A capture taken against the code that renders this screen right now. Stale
  // means the screen changed: it shows "no preview yet" until someone shoots it.
  const fresh = isFresh(snapKey, version);
  // No current shot: an older picture of it (this browser's last, or main's) is
  // shown marked Outdated rather than a blank frame.
  const shotVersion = fresh ? version : outdatedVersion(snapKey, version);
  const outdated = !fresh && shotVersion !== null;
  const wantLive = live && (interactive || !!forceLive);
  // The backup: no current picture, so this frame takes one itself. A screen
  // with no picture at all always; an Outdated one only once zoomed in, so a
  // zoomed-out board after a shared-file edit doesn't reshoot a whole page.
  // The screen the reviewer just left the slides stage on, still without one,
  // shoots first and even when an Outdated picture stands in; every other
  // backup capture stands aside until it lands.
  const captureKey = `${snapKey}|${version}`;
  const wanted = isWanted(snapKey);
  const heldBack = !wanted && shotWanted();
  const autoCapture =
    live &&
    inited &&
    !interactive &&
    !wantLive &&
    version !== null &&
    available !== false &&
    !fresh &&
    (shotVersion === null || detail === "full" || wanted) &&
    !heldBack &&
    gaveUp !== captureKey;

  // The slides stage never rewrites a mounted iframe's src. When the board
  // follows a navigation made *inside* the frame (onNavigate → new selected
  // screen → new src prop), the frame is already showing the destination —
  // resetting src would reload the app and destroy the state the reviewer just
  // walked into. Fresh selections remount through the stage's key instead.
  const pinnedSrc = useRef<string | null>(null);
  if (!mounted) pinnedSrc.current = null;
  else pinnedSrc.current ??= liveSrc;
  const frameSrc = interactive && pinnedSrc.current ? pinnedSrc.current : liveSrc;

  // A flag or the device switched on the board while this frame is pinned (a slide the
  // reviewer is mid-walk in): the page reloads where it stands, carrying the board's new
  // list and `os=`, rather than keeping the old ones until the next selection. A frame left
  // on the old `os=` shows the wrong look and no longer fits its screen's src, so every pin
  // on it parks as made elsewhere. The src attribute stays pinned, so React never
  // navigates the frame a second time.
  const srcQuery = src.includes("?") ? src.slice(src.indexOf("?")).split("#")[0] : "";
  const srcOff = urlOff(srcQuery) ?? "";
  const srcOs = new URLSearchParams(srcQuery).get(OS_PARAM) ?? "";
  const lastSrcLook = useRef(`${srcOff}|${srcOs}`);
  useEffect(() => {
    if (lastSrcLook.current === `${srcOff}|${srcOs}`) return;
    lastSrcLook.current = `${srcOff}|${srcOs}`;
    if (!interactive || !pinnedSrc.current) return;
    try {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      const params = new URLSearchParams(win.location.search);
      params.delete(OFF_PARAM);
      if (srcOs) params.set(OS_PARAM, srcOs);
      else params.delete(OS_PARAM);
      const q = params.toString();
      win.location.replace(withOff(`${win.location.pathname}${q ? `?${q}` : ""}${win.location.hash}`, parseOff(srcOff)));
    } catch {
      /* cross-origin target: the next selection carries the list */
    }
  }, [srcOff, srcOs, interactive]);

  // Which capture applies (viewport, seed, route version, size) and whether it's
  // already in memory. A persisted one is read off disk here — the frame paints
  // it without ever mounting the app. Off screen the picture is dropped, so the
  // browser can let go of its decoded pixels: a zoomed-out board of full-size
  // shots was gigabytes of bitmaps for frames nobody could see.
  useEffect(() => {
    if (!live || shotVersion === null || !isFresh(snapKey, shotVersion)) {
      setSnapUrl(undefined);
      return;
    }
    let on = true;
    const later = (url: string) => {
      if (on) setSnapUrl(url);
    };
    void (detail === "thumb" ? hydrateThumb(snapKey, shotVersion, thumbW, rank, later) : hydrateSnapshot(snapKey, shotVersion, rank)).then((url) => {
      // A thumb cut faster than this resolved wins over the full shot.
      if (on) setSnapUrl((detail === "thumb" && url ? getThumb(snapKey, thumbW) : undefined) ?? url);
    });
    return () => {
      on = false;
    };
  }, [live, detail, thumbW, snapKey, shotVersion, epoch, rank]);

  useEffect(() => {
    if (!(wantLive || autoCapture) || available !== null) return;
    let on = true;
    probeApp(src).then((ok) => on && setAvailable(ok));
    return () => {
      on = false;
    };
  }, [wantLive, autoCapture, available, src]);

  // Canvas boots. Go live is a press on THIS frame, so it jumps the boot queue
  // (a capture sweep may hold the slots). The backup capture waits its turn,
  // nearest first, and stays hidden under the placeholder while it runs. The
  // slides stage (interactive) mounts straight through: it is the one screen the
  // reviewer is looking at.
  useEffect(() => {
    if (interactive || !(wantLive || autoCapture)) return;
    if (!inited || available === false) return;
    const auto = !wantLive;
    const lane = auto && !wanted ? autoCaptures.acquire(rank) : null;
    let slot: ReturnType<typeof acquireBootSlot> | null = null;
    let on = true;
    let bail = 0;
    void (lane?.granted ?? Promise.resolve())
      .then(() => {
        if (!on) return;
        slot = acquireBootSlot(auto && !wanted ? rank : true);
        return slot.granted;
      })
      .then(() => {
        if (!on) return;
        setBootGranted(true);
        if (auto)
          bail = window.setTimeout(() => {
            if (!on) return;
            setGaveUp(captureKey);
            if (wanted) unwantShot(snapKey);
          }, CAPTURE_TIMEOUT_MS);
      });
    return () => {
      on = false;
      window.clearTimeout(bail);
      slot?.release();
      lane?.release();
      setBootGranted(false);
    };
  }, [interactive, wantLive, autoCapture, wanted, inited, available, snapKey, captureKey, rank]);

  useEffect(() => {
    if (!((interactive && wantLive) || bootGranted) || !available) {
      setMounted(false);
      setReady(false);
      return;
    }
    setMounted(true);
  }, [interactive, wantLive, bootGranted, available, liveSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // The Live badge tells the reviewer they're seeing the real page — never
  // shown for an invisible capture-only boot.
  useEffect(() => {
    onLiveChange?.(ready && wantLive);
  }, [ready, wantLive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Publish the booted frame for the exporter. Only a page the reviewer is
  // actually looking at counts: a capture-only boot is invisible and mid-flight.
  useEffect(() => {
    if (!captureApi) return;
    captureApi.current = ready && wantLive ? iframeRef.current : null;
    return () => {
      captureApi.current = null;
    };
  }, [captureApi, ready, wantLive]);

  // Once the page is ready, rasterize it into the session cache (the frame
  // captures itself — see src/review-capture.ts). Runs in the live path too,
  // so zooming out later is instant. The delay lets fonts, images, and the
  // page's own entrance animations finish, so the capture isn't a half-played
  // reveal — cheap to wait out, since capture-only boots render invisibly.
  useEffect(() => {
    if (!ready) return;
    if (isFresh(snapKey, version)) return;
    const el = iframeRef.current;
    if (!el) return;
    let on = true;
    const t = window.setTimeout(() => {
      void captureFrame(el, snapKey, version).then((url) => {
        if (on && url) setSnapUrl(url);
      });
    }, 900);
    return () => {
      on = false;
      window.clearTimeout(t);
    };
  }, [ready, snapKey, version]);

  // Leaving the slides stage (or walking on inside it) before this screen's
  // picture landed hands the shot to its canvas frame, first in line.
  useEffect(() => {
    if (!interactive || version === null) return;
    return () => {
      if (!isFresh(snapKey, version)) wantShot(snapKey);
    };
  }, [interactive, snapKey, version]);

  // Scroll math bridges two spaces: the page scrolls in viewport CSS px, pins
  // live in frame units. k converts between them.
  const k = frameW / viewport.w;

  const onLoad = () => {
    const win = iframeRef.current?.contentWindow;
    // Same-origin via the proxy; guard anyway (target could be cross-origin).
    try {
      if (win && scrollApi) {
        scrollApi.current = {
          get: () => win.scrollY * k,
          to: (y, smooth) => win.scrollTo({ top: y / k, behavior: smooth ? "smooth" : "auto" }),
        };
      }
      if (win && onScrollChange) {
        win.addEventListener("scroll", () => onScrollChange(win.scrollY * k), { passive: true });
      }
    } catch {
      /* cross-origin target: live view still works, scroll-aware pins don't */
    }
    // Double-rAF lets the app paint its first frame before the crossfade, so
    // the swap is snapshot → rendered page, never snapshot → white. rAF never
    // runs on hidden pages (background tab, headless review), so those swap
    // immediately — nobody is watching the fade — with a timeout backstop for
    // visibility flips mid-flight.
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      setReady(true);
    };
    if (document.visibilityState === "hidden") finish();
    else {
      requestAnimationFrame(() => requestAnimationFrame(finish));
      window.setTimeout(finish, 500);
    }
  };

  // Readiness detection. React's synthetic onLoad is unreliable on iframes
  // and the native load event can slip past the attach (fast localhost loads,
  // HMR remounts), so belt and suspenders: listen for load AND poll
  // readyState until the real document is in.
  useEffect(() => {
    if (!mounted) return;
    const el = iframeRef.current;
    if (!el) return;
    let done = false;
    const fire = () => {
      if (done) return;
      done = true;
      onLoad();
    };
    el.addEventListener("load", fire);
    const poll = window.setInterval(() => {
      try {
        if (el.contentDocument?.readyState === "complete" && el.contentWindow?.location.href !== "about:blank") {
          window.clearInterval(poll);
          fire();
        }
      } catch {
        window.clearInterval(poll); // cross-origin target: the load event has this
      }
    }, 120);
    return () => {
      el.removeEventListener("load", fire);
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  // In-frame navigation bridge (slides stage only). The app inside the frame
  // is a same-origin SPA, so its route changes are pushState calls that fire
  // no event the host can hear. Wrap the content window's history methods and
  // listen for popstate, reporting path+search so the board can follow the
  // walk. Installs once per document — a full-document load replaces the
  // global object (wrappers and marker die with it), so re-install on `load`.
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const onInteractRef = useRef(onInteract);
  onInteractRef.current = onInteract;
  useEffect(() => {
    if (!interactive || !mounted) return;
    const el = iframeRef.current;
    if (!el) return;
    const install = () => {
      try {
        const win = el.contentWindow as (Window & { __rvNavHooked?: boolean }) | null;
        if (!win || win.__rvNavHooked) return;
        win.__rvNavHooked = true;
        const emit = () => onNavigateRef.current?.(win.location.pathname + win.location.search);
        for (const m of ["pushState", "replaceState"] as const) {
          const orig = win.history[m].bind(win.history);
          win.history[m] = ((...args: Parameters<History["pushState"]>) => {
            orig(...args);
            emit();
          }) as History["pushState"];
        }
        win.addEventListener("popstate", emit);
        // Capture phase: heard before the app's own handlers change the page.
        const touch = () => onInteractRef.current?.();
        win.addEventListener("pointerdown", touch, true);
        win.addEventListener("keydown", touch, true);
      } catch {
        /* cross-origin target: live view still works, the board just can't follow */
      }
    };
    try {
      // Fast localhost loads can complete before this effect attaches.
      if (el.contentDocument?.readyState === "complete") install();
    } catch {
      /* cross-origin */
    }
    el.addEventListener("load", install);
    return () => el.removeEventListener("load", install);
  }, [interactive, mounted]);

  const cls = [
    "rv-frame-live",
    ready && wantLive && "is-live",
    !interactive && "is-inert",
    mounted && !ready && !snapUrl && "is-mounting",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div ref={rootRef} className={cls} data-snap-key={snapKey}>
      {mounted ? (
        <iframe
          ref={iframeRef}
          src={frameSrc}
          title={title}
          style={{
            width: viewport.w,
            // Rendered height must fill the frame body: cssHeight × k = 100%.
            height: `calc(100% / ${k})`,
            transform: `scale(${k})`,
            transformOrigin: "top left",
          }}
        />
      ) : null}
      {/* Under the page, always: it fades out once the real thing is in, and
          stays put if the app can't be reached. */}
      <div className="rv-frame-placeholder has-skeleton is-layer">
        <div className="rv-lowfi-skeleton" aria-hidden />
        {/* No name here: the title bar above already says it. Only trouble
            speaks; a page on its way in is just the gray pulse. */}
        {available === false ? (
          <div>
            <p className="rv-hint-line">Live page unreachable. Start the app&rsquo;s dev server.</p>
          </div>
        ) : live && inited && shotVersion === null && (autoCapture || mounted) && !wantLive ? (
          <div>
            <p className="rv-hint-line">Taking a preview&hellip;</p>
          </div>
        ) : live && inited && shotVersion === null && !mounted ? (
          <div>
            <p>No preview yet</p>
            <p className="rv-hint-line">Double-click to open it live.</p>
          </div>
        ) : null}
      </div>
      {/* The session capture: exact pixels of this page's own last render.
          Covers the skeleton whenever it exists; fades away under the live
          page the moment one is ready. */}
      {snapUrl ? <img className="rv-snap" src={snapUrl} alt="" draggable={false} decoding="async" /> : null}
      {snapUrl && outdated && !(ready && wantLive) ? (
        <span className="rv-snap-outdated" title="This screen's code changed since this picture. Open it live, or use Capture missing previews.">
          Outdated
        </span>
      ) : null}
    </div>
  );
}

/** The board's device pick as a link names it (app.tsx provides it): the web, or a phone. A
 *  frame's ↗ and Copy link open on it wherever the page exists there (link.ts). */
export const BoardDeviceContext = createContext<LinkDevice | null>(null);

/** Puts a complete link on the clipboard (link.ts `frameLink`), absolute. */
export async function copyFrameLink(src: string, opts: Parameters<typeof frameLink>[1]): Promise<void> {
  await navigator.clipboard.writeText(frameLink(src, { ...opts, origin: window.location.origin }));
}

export function ScreenFrame({
  screen,
  index,
  total,
  w,
  h,
  status,
  live,
  preferLive = true,
  detail,
  interactive = false,
  liveViewport,
  scrollApi,
  captureApi,
  onScrollChange,
  onNavigate,
  onInteract,
  off = NONE,
  offFlag = null,
}: {
  screen: Screen;
  /** Position within the flow, for the header count. */
  index: number;
  total: number;
  w: number;
  h: number;
  status: ReviewStatus | undefined;
  /** Whether to mount live content (in view, any zoom). Images always render. */
  live: boolean;
  /** Zoomed in far enough to offer Go live. The canvas paints pictures at
   *  every zoom; only the slides stage and Go live run the page. */
  preferLive?: boolean;
  /** Canvas only: thumbnail or full-size picture (LiveScreen's `detail`). */
  detail?: "thumb" | "full";
  /** Slides stage: pointer events reach the live page, tall images scroll. */
  interactive?: boolean;
  /** Layout viewport for live url frames (defaults to desktop 1440×900). */
  liveViewport?: { w: number; h: number };
  scrollApi?: MutableRefObject<FrameScrollApi | null>;
  /** Handle on this frame's booted iframe, for a WYSIWYG PNG export. */
  captureApi?: MutableRefObject<HTMLIFrameElement | null>;
  onScrollChange?: (top: number) => void;
  /** Interactive url frames: reports in-frame SPA navigations (path+search). */
  onNavigate?: (url: string) => void;
  /** Interactive url frames: a press or key inside the page, before it acts. */
  onInteract?: () => void;
  /** Feature flags that are off on the board (src/flags.ts): a shared screen's src carries
   *  them as `?off=`, so the page inside renders without those features. */
  off?: OffSet;
  /** The flag that turns THIS screen off: it renders as designed (its src is never gated),
   *  dimmed, labelled, inert, with its link-out disabled. */
  offFlag?: FlagKey | null;
}) {
  const [liveOn, setLiveOn] = useState(false);
  // Per-frame opt-in to the live page. Cleared on zoom-out so panning back in
  // doesn't leave a trail of booted apps behind the reviewer.
  const [goLive, setGoLive] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!preferLive) setGoLive(false);
  }, [preferLive]);

  // Image frames scroll inside .rv-frame-body (slides only); expose the same
  // scroll API live frames get so pin math never cares about the source kind.
  useEffect(() => {
    if (!interactive || !scrollApi || screen.source.kind === "url") return;
    const el = bodyRef.current;
    if (!el) return;
    scrollApi.current = {
      get: () => el.scrollTop,
      to: (y, smooth) => el.scrollTo({ top: y, behavior: smooth ? "smooth" : "auto" }),
    };
  }, [interactive, scrollApi, screen.source.kind]);

  const cls = [status ? `rv-screen-frame is-status ${statusClass(status)}` : "rv-screen-frame", offFlag && "is-off"]
    .filter(Boolean)
    .join(" ");
  // An off screen keeps its own src (renders as designed); every other screen carries the OFF list.
  const src = screen.source.kind === "url" ? flaggedSrc(screen.source.src, off, offFlag) : "";
  /* The link out names the whole state (link.ts): the device on show and the board's flags. */
  const boardDevice = useContext(BoardDeviceContext);
  const linkDevice = screen.source.kind === "url" ? frameDevice(screen.source.src, boardDevice) : null;
  const linkOpts = { device: linkDevice, off, seed: screen.source.kind === "url" ? screen.source.seed : undefined };
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);
  const linkName = linkDevice ? ` (${deviceLabel(linkDevice)})` : "";
  return (
    <div className={cls} style={{ width: w, height: h }}>
      <div className="rv-frame-head">
        {/* The bar truncates; the tooltip is the whole name. */}
        <span className="rv-title" title={screen.title}>
          {screen.title}
        </span>
        {/* Straight out to the real page, no board chrome around it — the frame
            already knows the route AND the mid-flow seed, so it opens on the
            state you were looking at rather than at step one. New tab: the
            board is a place you were in the middle of. */}
        {offFlag ? <span className="rv-off-badge">Off · {flagLabel(offFlag)}</span> : null}
        {screen.source.kind === "url" && offFlag ? (
          <span
            className="rv-frame-open is-off"
            role="link"
            aria-disabled="true"
            title={`Turn on ${flagLabel(offFlag)} to preview`}
            aria-label={`Open ${screen.title} in the app: turn on ${flagLabel(offFlag)} to preview`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <OpenExternal size={13} />
          </span>
        ) : screen.source.kind === "url" ? (
          <>
            <button
              type="button"
              className={copied ? "rv-frame-open is-copied" : "rv-frame-open"}
              title={copied ? "Link copied" : `Copy link to ${screen.title}${linkName}`}
              aria-label={copied ? "Link copied" : `Copy link to ${screen.title}${linkName}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (screen.source.kind === "url")
                  void copyFrameLink(screen.source.src, linkOpts).then(() => setCopied(true));
              }}
            >
              {copied ? <Check size={13} /> : <Link size={13} />}
            </button>
            <a
              href={frameLink(screen.source.src, linkOpts)}
              target="_blank"
              rel="noreferrer"
              className="rv-frame-open"
              title={`Open ${screen.title} in the app${linkName} (new tab)`}
              aria-label={`Open ${screen.title} in the app${linkName}, new tab`}
              // The canvas pans on pointerdown; without this, reaching for the
              // link drags the board out from under it.
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <OpenExternal size={13} />
            </a>
          </>
        ) : null}
        {liveOn ? (
          <span className="rv-live-badge" title="Rendering the real page from the app's dev server">
            <span className="rv-live-dot" aria-hidden />
            Live
          </span>
        ) : screen.source.kind === "url" && !interactive && preferLive ? (
          // Zoomed in on a cached frame: the picture is current, so the app
          // isn't running behind it. One press if you want to poke at it.
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setGoLive(true)}
            className="rv-live-badge is-action"
            title="Boot the real page in this frame"
          >
            {goLive ? "Starting…" : "Go live"}
          </button>
        ) : null}
        <span className="rv-n">
          {index + 1}/{total}
        </span>
      </div>
      <div
        ref={bodyRef}
        className="rv-frame-body"
        onScroll={
          interactive && screen.source.kind !== "url"
            ? (e) => onScrollChange?.((e.target as HTMLElement).scrollTop)
            : undefined
        }
      >
        {screen.source.kind === "image" ? (
          <img src={assetUrl(screen.source.src)} alt={screen.title} draggable={false} />
        ) : screen.source.kind === "url" ? (
          <LiveScreen
            src={src}
            seed={screen.source.seed}
            title={screen.title}
            live={live}
            detail={detail}
            forceLive={goLive}
            interactive={interactive}
            frameW={w}
            viewport={screen.device === "phone" ? LIVE_VIEWPORTS.mobile : (liveViewport ?? LIVE_VIEWPORTS.desktop)}
            scrollApi={scrollApi}
            captureApi={captureApi}
            onScrollChange={onScrollChange}
            onLiveChange={setLiveOn}
            onNavigate={onNavigate}
            onInteract={onInteract}
          />
        ) : live ? (
          <div className="rv-screen-el">{screen.source.render()}</div>
        ) : (
          <div className="rv-frame-placeholder has-skeleton">
            <div className="rv-lowfi-skeleton" aria-hidden />
          </div>
        )}
      </div>
    </div>
  );
}

type WarmJob = { key: string; liveSrc: string; version: string | null; viewport: { w: number; h: number } };

/** On-demand capture sweep: boots each url screen in `shots` that has no CURRENT
 *  shot, photographs it, and tears it down, through the shared bounded queue.
 *  Mounted only while the reviewer has asked for it (the board menu's Capture
 *  missing previews), and only for the page they're on. It used to run by
 *  itself across every page of the project on every visit, which on a cold
 *  cache (any localhost, any changed screen) meant a dozen apps booting in the
 *  background for as long as the board was open.
 *
 *  Reports what's left after each screen and calls `onDone` when nothing is,
 *  including screens that failed to load (they stay "no preview yet"). */
export function SnapshotWarmer({
  shots,
  onProgress,
  onDone,
}: {
  shots: { src: string; seed?: ScreenSeed; viewport: { w: number; h: number } }[];
  onProgress?: (done: number, total: number) => void;
  onDone?: () => void;
}) {
  useSyncExternalStore(subscribeSnapshots, snapshotEpoch);
  const [ready, setReady] = useState(false);
  const [finished, setFinished] = useState<ReadonlySet<string>>(() => new Set());
  // The work list is fixed when the sweep starts, so the count reads "3 of 12"
  // rather than a total that shrinks as shots land.
  const [todo, setTodo] = useState<WarmJob[] | null>(null);
  useEffect(() => {
    let on = true;
    void snapshotsReady().then(() => on && setReady(true));
    return () => {
      on = false;
    };
  }, []);
  useEffect(() => {
    if (!ready || todo) return;
    const seen = new Set<string>();
    const list: WarmJob[] = [];
    for (const s of shots) {
      const liveSrc = seededSrc(s.src, s.seed);
      const key = snapshotKey(liveSrc, s.viewport.w);
      const version = versionFor(liveSrc);
      if (seen.has(key) || isFresh(key, version)) continue;
      seen.add(key);
      list.push({ key, liveSrc, version, viewport: s.viewport });
    }
    setTodo(list);
  }, [ready, todo, shots]);

  const pending = todo?.filter((t) => !finished.has(t.key) && !isFresh(t.key, t.version)) ?? null;
  const left = pending?.length ?? null;
  const total = todo?.length ?? 0;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (left === null) return;
    onProgressRef.current?.(total - left, total);
    if (left === 0) onDoneRef.current?.();
  }, [left, total]);

  if (!pending?.length) return null;
  return (
    <div aria-hidden style={{ position: "fixed", left: -20000, top: 0, pointerEvents: "none" }}>
      {pending.map((t) => (
        <WarmBoot
          key={t.key}
          liveSrc={t.liveSrc}
          snapKey={t.key}
          version={t.version}
          viewport={t.viewport}
          onFinish={() => setFinished((f) => new Set(f).add(t.key))}
        />
      ))}
    </div>
  );
}

function WarmBoot({
  liveSrc,
  snapKey: cacheKey,
  version,
  viewport,
  onFinish,
}: {
  liveSrc: string;
  snapKey: string;
  version: string | null;
  viewport: { w: number; h: number };
  onFinish: () => void;
}) {
  const [granted, setGranted] = useState(false);
  const [done, setDone] = useState(false);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  useEffect(() => {
    if (done) onFinishRef.current();
  }, [done]);
  const ref = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (done) return;
    // Nearest first, by where this screen's frame sits on the canvas (none on
    // show, e.g. the other device's: after every one that is).
    const slot = acquireBootSlot(() => distanceFromCenter(frameEl(cacheKey)));
    let on = true;
    let bail = 0;
    void slot.granted.then(() => {
      if (!on) return;
      setGranted(true);
      // Backstop: a page that never loads gives its slot back; the screen's own
      // frame retries whenever the reviewer actually visits it. The clock
      // starts when the boot does — started at mount, a screen still WAITING
      // behind 12 others timed itself out before its turn came, which is why a
      // sweep of ~140 screens only ever finished the first half.
      bail = window.setTimeout(() => on && setDone(true), CAPTURE_TIMEOUT_MS);
    });
    return () => {
      on = false;
      window.clearTimeout(bail);
      slot.release();
    };
  }, [done, cacheKey]);

  if (done || !granted) return null;
  return (
    <iframe
      ref={ref}
      src={liveSrc}
      title="Snapshot warmer"
      onLoad={() => {
        // Same settle delay as visible frames: let entrance animations finish
        // so the capture isn't a half-played reveal.
        window.setTimeout(() => {
          const el = ref.current;
          if (!el) {
            setDone(true);
            return;
          }
          void captureFrame(el, cacheKey, version).then(() => setDone(true));
        }, 900);
      }}
      style={{ width: viewport.w, height: viewport.h, border: 0 }}
    />
  );
}

/** Per-screen sign-off control. Explicit buttons (not a mystery cycle) so a
 *  reviewer can see and set the state at a glance; clicking the active one
 *  clears it back to unreviewed. */
const REVIEW_OPTIONS: { status: ReviewStatus; label: string }[] = [
  { status: "good", label: "Sign off" },
  { status: "needs", label: "Needs work" },
];

export function ScreenReviewBar({
  status,
  entry,
  onSet,
}: {
  status: ReviewStatus | undefined;
  /** Full entry for the active status, so its tooltip can say who set it. */
  entry?: ReviewEntry;
  onSet: (status: ReviewStatus | undefined) => void;
}) {
  if (!SHOW_REVIEW_STATUS) return null;
  return (
    <div onPointerDown={(e) => e.stopPropagation()} className="rv-review-bar" role="group" aria-label="Mark this screen">
      {REVIEW_OPTIONS.map((opt) => {
        const active = status === opt.status;
        // Always statusClass'd: the dot previews the color the button would
        // apply, and hover pulls the border toward it (is-action grammar).
        const attribution = active ? statusAttribution(entry) : null;
        return (
          <button
            key={opt.status}
            type="button"
            onClick={() => onSet(active ? undefined : opt.status)}
            aria-pressed={active}
            className={`rv-pill is-action ${statusClass(opt.status)}${active ? " is-on" : ""}`}
            title={
              active
                ? `${attribution ?? STATUS_LABEL[opt.status]} · click to clear`
                : `Set ${STATUS_LABEL[opt.status]}`
            }
          >
            <span className={`rv-dot ${statusClass(opt.status)}`} aria-hidden />
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
