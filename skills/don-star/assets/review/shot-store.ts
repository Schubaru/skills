// The SERVER tier of the preview cache: shots built in CI and served from a
// public bucket, shared by every reviewer.
//
// The board used to hold captures only in the reviewer's own browser, so every
// person, device and profile paid a full ~190-screen boot sweep of its own, and
// nothing anyone warmed ever helped anyone else. Now a push to main photographs
// whatever it changed (scripts/build-shots.ts) and everybody paints from the
// same bitmaps — including on localhost, where only the screens you're actively
// editing miss.
//
// Three tiers, in order (snapshot-cache.ts drives them):
//   1. IndexedDB      — this browser has it already, no network at all
//   2. here           — the bucket, immutable + CDN-cached, then written to (1)
//   3. nobody has one — the frame shows main's (or its own last) picture marked
//      Outdated, or "no preview yet"; the slides stage, Go live and the board
//      menu's Capture missing previews are the only things that boot apps
//     
//
// The CI job can be fully async: until it finishes, a changed screen shows an
// outdated picture. There is no broken state to wait out.
//
// Configured in __DS_APP_DIR__/.env (a public bucket), so localhost reads it too.

import { versionResolver } from "./screen-versions";
import { indexGen, SHOT_EXT, SHOT_INDEX_FILE, shotName, type ShotIndex } from "./shot-name";

/** Public base URL of the bucket folder holding the shots + their index.
 *  Trailing slash trimmed so callers can always join with one. */
const BASE = (import.meta.env.VITE_SHOTS_URL as string | undefined)?.replace(/\/+$/, "") ?? "";

/** Names known to exist on the server. Empty until the index loads, and empty
 *  forever if it can't be reached — both read as "boot it yourself". */
let names: Set<string> = new Set();
/** Generation the loaded index declares — part of every shot's name. */
let gen = 1;
/** The route version main's code gives a src, from the index's own manifest. */
let mainVersionOf: ((liveSrc: string) => string) | null = null;
let loaded: Promise<boolean> | null = null;

export function shotsConfigured(): boolean {
  return !!BASE;
}

/** Reads the index once. Resolves false when shots are off or unreachable.
 *
 *  The index is the ONE mutable object in the store, so it's the only thing
 *  that must not be cached hard — the shots it points at are immutable and can
 *  be cached forever. */
export function loadShotIndex(): Promise<boolean> {
  loaded ??= !BASE
    ? Promise.resolve(false)
    : fetch(`${BASE}/${SHOT_INDEX_FILE}`, { cache: "no-cache" })
        .then((r) => (r.ok ? (r.json() as Promise<ShotIndex>) : null))
        .then((idx) => {
          if (!idx?.names?.length) return false;
          names = new Set(idx.names);
          gen = indexGen(idx);
          mainVersionOf = idx.versions ? versionResolver(idx.versions) : null;
          return true;
        })
        .catch(() => false);
  return loaded;
}

/** "Refresh previews" re-reads the index (snapshot-cache.ts clearSnapshots), so
 *  shots CI has written since the board opened show up without a reload. */
export function forgetShotIndex(): void {
  names = new Set();
  loaded = null;
}

/** Whether the server holds a shot for this exact screen at this exact version.
 *  Sync, because it is asked from the render path. */
export function serverHasShot(liveSrc: string, viewportW: number, version: string | null): boolean {
  const name = shotName(liveSrc, viewportW, version, gen);
  return !!name && names.has(name);
}

/** When this screen's code differs from main's (a branch, a local edit) and the
 *  server holds main's shot of it: the version that shot was taken at, so the
 *  frame can paint it marked Outdated. Null otherwise. */
export function serverOutdatedVersion(liveSrc: string, viewportW: number, current: string | null): string | null {
  const v = mainVersionOf?.(liveSrc);
  if (!v || v === current) return null;
  const name = shotName(liveSrc, viewportW, v, gen);
  return name && names.has(name) ? v : null;
}

/** Fetches the shot itself. Null whenever it isn't there — the caller boots the
 *  live page instead, which is also what happens in the window between a push
 *  and the CI job catching up.
 *
 *  A miss here after a hit in `serverHasShot` is possible and fine: the index
 *  can be a few seconds stale against a bucket that is still being written. */
export async function fetchShot(
  liveSrc: string,
  viewportW: number,
  version: string | null,
): Promise<Blob | null> {
  const name = shotName(liveSrc, viewportW, version, gen);
  if (!name || !BASE) return null;
  try {
    const res = await fetch(`${BASE}/${name}.${SHOT_EXT}`, { cache: "force-cache" });
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size ? blob : null;
  } catch {
    return null;
  }
}
