// A FRAME'S LINK IS THE WHOLE STATE: every page of a flow needs a URL that can be copied to
// recreate exactly what the frame shows. A link that leaves anything to the opening browser
// (its saved switches, its window width, its tab's memory) looks different in two browsers.
//
// So a link names everything the URL can carry:
//   · the DEVICE: `os=responsive|ios|android` (review-device.ts), on every route in APP_PATHS;
//   · the FLAGS: `off=` always on those routes, empty meaning every feature on (review-flags.ts),
//     plus `on=` for a sticky or opt-in flag that is on;
//   · the PERSONA: the default demo persona when the src names none (review-options.ts PERSONA);
//   · the SEED: the frame's mid-flow `#rv-seed=` (review-seed.ts), as the frame boots it.
// Pure, so the rule is tested (link.test.ts).

import { DEFAULT_OS, OS_PARAM, isAppPath, namedSurface, setDevice, type OsId } from "../review-device";
import { OFF_PARAM, ON_PARAM, OPT_IN, STICKY_OFF, serializeOff, withOff, writtenOff, type OffSet } from "../review-flags";
import { PERSONA } from "../review-options";
import { seededSrc, type ScreenSeed } from "../review-seed";

/** What a link opens on: the website, or the app on one phone. */
export type LinkDevice = "web" | OsId;

export const LINK_DEVICES: { id: LinkDevice; label: string }[] = [
  { id: "web", label: "Web" },
  { id: "ios", label: "iPhone" },
  { id: "android", label: "Android" },
];

export const deviceLabel = (d: LinkDevice) => LINK_DEVICES.find((x) => x.id === d)!.label;

const split = (src: string) => {
  const hashAt = src.indexOf("#");
  const head = hashAt < 0 ? src : src.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : src.slice(hashAt);
  const q = head.indexOf("?");
  return { path: q < 0 ? head : head.slice(0, q), params: new URLSearchParams(q < 0 ? "" : head.slice(q + 1)), hash };
};

const join = (path: string, params: URLSearchParams, hash: string) => {
  const q = params.toString().replace(/%2C/g, ",");
  return `${path}${q ? `?${q}` : ""}${hash}`;
};

/** The devices a page exists on: all three for a route in APP_PATHS, none otherwise (its link
 *  stays as authored). */
export function devicesFor(src: string): LinkDevice[] {
  return isAppPath(split(src).path) ? ["web", "ios", "android"] : [];
}

/** The device a frame is showing: what its src names, else the board's pick when the page
 *  exists there, else the page's first device. Null for a page with none. */
export function frameDevice(src: string, board: LinkDevice | null): LinkDevice | null {
  const devices = devicesFor(src);
  if (devices.length === 0) return null;
  const { params } = split(src);
  const surface = namedSurface(params.toString());
  if (surface === "web") return "web";
  const os = params.get(OS_PARAM);
  if (os === "ios" || os === "android") return os;
  if (surface === "native") return board && board !== "web" ? board : DEFAULT_OS;
  return board && devices.includes(board) ? board : devices[0]!;
}

/** The src with its device named in `os=`. Unchanged for a page not on that device. */
export function pinDevice(src: string, device: LinkDevice): string {
  if (!devicesFor(src).includes(device)) return src;
  const { path, params, hash } = split(src);
  return join(path, setDevice(params, device), hash);
}

/** The src naming its flags outright: `off=` is always written, empty for every feature on, so
 *  the opening browser's own saved switches never decide. A sticky or opt-in flag that is ON is
 *  forced with `on=`: an `off=` alone never turns it back on for a viewer who has it off. */
export function pinOff(src: string, off: OffSet): string {
  const { path, params, hash } = split(src);
  params.set(OFF_PARAM, writtenOff(off));
  const on = serializeOff(new Set([...STICKY_OFF, ...OPT_IN].filter((k) => !off.has(k))));
  if (on) params.set(ON_PARAM, on);
  else params.delete(ON_PARAM);
  return join(path, params, hash);
}

/** The src naming its persona: a page whose URL names none shows the default one (a frame has
 *  no memory), and the link says so rather than leave it to the opening tab. */
export function pinPersona(src: string): string {
  if (!PERSONA) return src;
  const { path, params, hash } = split(src);
  if (params.has(PERSONA.param)) return src;
  params.set(PERSONA.param, PERSONA.default);
  return join(path, params, hash);
}

/** THE LINK: a frame's page, on one device, with the board's flags and the frame's seed.
 *  `device` null keeps the src's own (a page with no device). Relative unless `origin`. */
export function frameLink(
  src: string,
  opts: { device: LinkDevice | null; off: OffSet; seed?: ScreenSeed; origin?: string },
): string {
  const device = opts.device ? pinDevice(src, opts.device) : src;
  const pinned = devicesFor(src).length > 0 ? pinPersona(pinOff(device, opts.off)) : withOff(src, opts.off);
  return `${opts.origin ?? ""}${seededSrc(pinned, opts.seed)}`;
}

/** THE ADDRESS BAR NAMES THE STATE TOO: what a top-level page's URL should read when a viewer
 *  switches a control, pinned as a frame's link pins it. Null when the page carries no state. */
export function addressFor(
  src: string,
  opts: { device: LinkDevice | null; off: OffSet; persona?: string | null; carry?: Record<string, string> },
): string | null {
  if (devicesFor(src).length === 0) return null;
  const pinned = pinOff(opts.device ? pinDevice(src, opts.device) : src, opts.off);
  if (!opts.persona && !opts.carry) return pinned;
  const { path, params, hash } = split(pinned);
  if (opts.persona && PERSONA) params.set(PERSONA.param, opts.persona);
  for (const [k, v] of Object.entries(opts.carry ?? {})) if (!params.has(k)) params.set(k, v);
  return join(path, params, hash);
}
