/*
  THE DEVICE. `?os=responsive|ios|android` says which look a page is shown in: the website at
  any width, or the app on one phone. It is COSMETIC ONLY: the harness writes it, and your app
  may read it (`usePlatform()`) to wear that phone's chrome (tab bar, back button, hit areas).
  No storage: two board frames can show two platforms without one leaking into the other.

  The board's device control (Responsive · iPhone · Android) sizes frames from OSES and writes
  `os=` onto every frame whose route matches APP_PATHS (src/review-options.ts).
*/
import { useLocation } from "react-router-dom";
import { APP_PATHS } from "./review-options";

export type OsId = "ios" | "android";
export type Os = { id: OsId; label: string; device: string; w: number; h: number };

/** The phones, in CSS px. */
export const OSES: Os[] = [
  { id: "ios", label: "iPhone", device: "iPhone Pro", w: 402, h: 874 },
  { id: "android", label: "Android", device: "Pixel", w: 412, h: 915 },
];

export const OS_PARAM = "os";
/** `os=responsive`: the website's look, named on the URL like a phone. */
export const RESPONSIVE = "responsive";
/** An older device param (`surface=web|native`): read for old links, never written. */
export const LEGACY_SURFACE_PARAM = "surface";

/** The look a URL names: the website or a phone. */
export type DeviceId = "web" | OsId;

/** True for a route that follows the board's device pick. */
export function isAppPath(src: string): boolean {
  if (!APP_PATHS) return false;
  return APP_PATHS.test(src.split(/[?#]/)[0] ?? src);
}

/** Web or the app, as the URL names it; null when it names neither. */
export function namedSurface(search: string): "web" | "native" | null {
  const params = new URLSearchParams(search);
  const legacy = params.get(LEGACY_SURFACE_PARAM);
  if (legacy === "web" || legacy === "native") return legacy;
  const os = params.get(OS_PARAM);
  if (os === RESPONSIVE) return "web";
  return os === "ios" || os === "android" ? "native" : null;
}

/** Write a device onto params: `os=` alone, the old `surface=` dropped. */
export function setDevice(params: URLSearchParams, device: DeviceId): URLSearchParams {
  params.delete(LEGACY_SURFACE_PARAM);
  params.set(OS_PARAM, device === "web" ? RESPONSIVE : device);
  return params;
}

/** The phone a URL that names none is shown on. */
export const DEFAULT_OS: OsId = "ios";

export const osOf = (id: OsId): Os => OSES.find((o) => o.id === id)!;

/** THE BOARD'S PICK, FOR A FRAME THAT NAMES NONE: the board publishes its device control on its
 *  own window (review/app.tsx); a same-origin frame whose URL names no platform reads it here.
 *  Per window, never storage, so two boards never mix. */
export type BoardLook = { os: OsId; surface: "native" | "web" };
export const BOARD_LOOK_KEY = "__rvLook";

export function boardLook(): BoardLook | null {
  try {
    if (window.parent === window) return null;
    const look = (window.parent as unknown as Record<string, unknown>)[BOARD_LOOK_KEY] as BoardLook | undefined;
    return look && (look.os === "ios" || look.os === "android") ? look : null;
  } catch {
    return null;
  }
}

/** The phone the search string names, or null for none (`os=responsive` names no phone). */
export function readOs(search: string): OsId | null {
  const v = new URLSearchParams(search).get(OS_PARAM);
  return v === "ios" || v === "android" ? v : null;
}

/** For the app: the phone this page is shown on, or null for the website. The URL first, then
 *  the board's pick for a frame that names none. */
export function usePlatform(): OsId | null {
  const { search } = useLocation();
  if (namedSurface(search) === "web") return null;
  const look = boardLook();
  return readOs(search) ?? (look?.surface === "native" ? look.os : null);
}

/** A src with `os=` set, before the hash. Any route outside APP_PATHS is returned as it was. */
export function withOs(src: string, os: OsId): string {
  if (!isAppPath(src)) return src;
  const hashAt = src.indexOf("#");
  const head = hashAt < 0 ? src : src.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : src.slice(hashAt);
  const [path, query = ""] = head.split("?");
  const params = setDevice(new URLSearchParams(query), os);
  return `${path}?${params.toString().replace(/%2C/g, ",")}${hash}`;
}
