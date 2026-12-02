// THE LOOK: how one device view of the board turns an authored screen into the
// frame it actually shows — its size, and the URL it boots.
//
// This is ONE function on purpose. The board (app.tsx) and the CI shooter
// (scripts/build-shots.ts) must agree to the byte on a frame's live URL and
// layout viewport, because both go into the shot's content-addressed name
// (shot-name.ts). When the device control landed (2026-10-02) the board
// started writing `os=` onto every /app frame and sizing it to the phone,
// while the shooter kept hashing the authored URL at 390 — so every shot it
// uploaded had a name no frame ever asked for, and the whole redesign board
// booted live on every visit. Keeping the transform here, called from both
// sides, is what stops that from happening again.
//
// The shooter builds the DEFAULT look only (`defaultLook`): the iPhone on a
// `platforms` board, the web on desktop. Android and the desktop "app" view
// are off-default picks, and a frame on those boots live, as any unshot frame
// does. The same holds for the feature flags: a board that declares `flags`
// writes its OFF list into every frame's src (`flaggedSrc`), so the shooter
// shoots the default list (`defaultOff`). It used to shoot the bare src, and no
// frame on the redesign or devices boards ever found its shot.

import { DEFAULT_OFF, offFlag, withOff, type FlagKey, type OffSet } from "../review-flags";
import { DEFAULT_OS, isAppPath, namedSurface, osOf, setDevice, withOs, type OsId } from "../review-device";
import { DEFAULT_SCREEN_W, LIVE_VIEWPORTS, MOBILE_FRAME, type Flow, type ReviewProject, type Screen, type ViewportMode } from "./model";

export type Look = {
  /** The phone every frame wears on a `platforms` board; null on any other board. */
  os: OsId | null;
  /** Desktop frames: the web filling the frame, or the app on the phone. */
  desk: "web" | "app";
};

/** What a board shows before anyone picks: the iPhone on a `platforms` board, the web. */
export function defaultLook(project: ReviewProject): Look {
  return { os: project.platforms ? DEFAULT_OS : null, desk: "web" };
}

/** The flags a viewer who never switched one has off, on this board: the defaults among the
 *  flags it declares. A board without `flags` passes none to its frames. */
export function defaultOff(project: Pick<ReviewProject, "flags">): OffSet {
  return new Set([...DEFAULT_OFF].filter((k) => project.flags?.includes(k)));
}

/** The flag that turns this screen off on the board, or null when it shows. */
export function screenOff(off: OffSet, flow: Pick<Flow, "requires">, screen: Pick<Screen, "requires">): FlagKey | null {
  if (off.size === 0) return null;
  return offFlag(off, [...(flow.requires ?? []), ...(screen.requires ?? [])]);
}

/** The src a url frame boots: a screen its flags turn off keeps its own (it renders as
 *  designed, dimmed); every other screen carries the OFF list. */
export function flaggedSrc(src: string, off: OffSet, offBy: FlagKey | null): string {
  return offBy ? src : withOff(src, off);
}

const isRedesign = (src: string) => isAppPath(src);
/** The src with `os=responsive` set (before the hash, replacing any phone): the frame asks for
 *  the website. */
const withWeb = (src: string) => {
  const hashAt = src.indexOf("#");
  const head = hashAt < 0 ? src : src.slice(0, hashAt);
  const [path, query = ""] = head.split("?");
  const params = setDevice(new URLSearchParams(query), "web");
  return `${path}?${params.toString().replace(/%2C/g, ",")}${hashAt < 0 ? "" : src.slice(hashAt)}`;
};
const queryOf = (src: string) => src.split("#")[0]!.split("?")[1] ?? "";
/** The src was authored for one surface: an old `surface=`, or `os=responsive`. A src naming
 *  only a phone is still the board's to frame as the web on desktop. */
const namesSurface = (src: string) => /[?&]surface=/.test(src) || namedSurface(queryOf(src)) === "web";

/** The LAYOUT viewport a page's live frames render at: the worn phone's own
 *  size on mobile, else the project's (or the stock) viewport for the device. */
export function lookViewport(project: ReviewProject, device: ViewportMode, os: OsId | null): { w: number; h: number } {
  const base = project.viewports?.[device] ?? LIVE_VIEWPORTS[device];
  return os && device === "mobile" ? { w: osOf(os).w, h: osOf(os).h } : base;
}

/** The layout viewport of ONE screen: a screen authored as a phone keeps the
 *  phone viewport on desktop too. */
export function screenViewport(
  project: ReviewProject,
  device: ViewportMode,
  os: OsId | null,
  screen: Screen,
): { w: number; h: number } {
  return screen.device === "phone" ? LIVE_VIEWPORTS.mobile : lookViewport(project, device, os);
}

/** The board as one device shows it: every screen's frame size and src. */
export function lookProject(project: ReviewProject, device: ViewportMode, look: Look): ReviewProject {
  const { os, desk } = look;
  const devViewport = project.viewports?.[device] ?? LIVE_VIEWPORTS[device];
  const devDeskApp = !!os && device === "desktop" && desk === "app";
  if (device === "desktop") {
    // Every live desktop frame is a browser WINDOW at the live viewport's aspect (1440×900),
    // never a whole page: a screen authored 6200 tall is not what a user's screen looks
    // like, and fits into a phone-shaped strip. The page scrolls inside the frame. A
    // phone-sized screen takes the default desktop width, and /app is asked for its
    // web surface (a bare URL is the native app, which draws a device frame at `lg`).
    const desktopW = Math.max(
      DEFAULT_SCREEN_W,
      project.screen?.w ?? 0,
      ...project.pages.flatMap((p) => p.flows.flatMap((f) => f.screens.map((x) => (x.source.kind === "url" ? (x.w ?? 0) : 0)))),
    );
    const wide = <S extends Screen>(s: S): S => {
      if (s.source.kind !== "url" || s.device === "phone") return s;
      // ONE width per project, so a row of frames reads as one screen size: the widest
      // authored desktop width, which a phone-authored screen takes too.
      const w = desktopW;
      const h = Math.round((w * devViewport.h) / devViewport.w);
      const src = s.source.src;
      const web = isRedesign(src) && !namesSurface(src) ? withWeb(src) : src;
      // The app on a phone instead (`desk`): the bare URL's native surface, on the chosen phone.
      // A screen authored for one surface keeps it.
      const app = devDeskApp && os && isRedesign(src) && !namesSurface(src) ? withOs(src, os) : null;
      return { ...s, w, h, source: { ...s.source, src: app ?? web } };
    };
    return {
      ...project,
      pages: project.pages.map((p) => ({
        ...p,
        flows: p.flows.map((f) => ({ ...f, screens: f.screens.map(wide) })),
        branchLanes: p.branchLanes?.map((l) => ({ ...l, screens: l.screens?.map(wide) })),
      })),
    };
  }
  // A board that wears the phone frames every screen at its size, carrying `os=`. A
  // `os=responsive` frame is a phone's browser, not the app: sized, not dressed.
  const worn = os ? osOf(os) : null;
  const mobile = <S extends Screen>(s: S): S =>
    !worn
      ? { ...s, w: MOBILE_FRAME.w, h: MOBILE_FRAME.h }
      : s.source.kind === "url" && namedSurface(queryOf(s.source.src)) !== "web"
        ? { ...s, w: worn.w, h: worn.h, source: { ...s.source, src: withOs(s.source.src, worn.id) } }
        : { ...s, w: worn.w, h: worn.h };
  return {
    ...project,
    pages: project.pages.map((p) => ({
      ...p,
      flows: p.flows.map((f) => ({ ...f, screens: f.screens.map(mobile) })),
      // The Flow view's lane-local screens follow the same device swap.
      branchLanes: p.branchLanes?.map((l) => ({ ...l, screens: l.screens?.map(mobile) })),
    })),
  };
}
