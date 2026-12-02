/*
  The hosted MCP's SCREEN SNAPSHOTS: what one is, where it is
  stored, and the rows that say who may read it. A library, not a job: the
  review-shots job (scripts/build-shots.ts) already opens every changed board
  frame in a headless browser to photograph it, so it takes the MCP snapshot
  in the SAME visit, after its own picture. One install, one build, one boot
  per screen for both.

    npx tsx scripts/build-shots.ts --out .shots-local --limit 20   # both, local
    npx tsx scripts/build-shots.ts --no-mcp                        # shots only
    npx tsx scripts/build-shots.ts --mcp-rows                      # write mcp_screens from the bucket

  Needs the extractor bundle beside dist/:
    npm run mcp:extract                                  # → .mcp-build/extract.js

  WHAT A SNAPSHOT IS. One board frame (a project's screen, at its default look,
  desktop and mobile) with its prices blanked on the page, photographed, then
  read by the dev-mode extractor (src/dev/extract.ts): JSX (compact and full),
  HTML, compiled CSS as blocks, tokens, icons, assets, component facts, and,
  since format 2, what is hidden, a section outline, and where
  each section lands in the text, so the MCP can answer a screen in parts
  that fit an agent's limit. The JSON is sanitized
  (src/mcp/sanitize.ts) and gated by `leakHits()`: a snapshot with a hit is
  NEVER uploaded, and the job's MCP check fails so a person decides.

  WHY SNAPSHOTS, NOT A LIVE BROWSER. The MCP never opens the app. It can only
  hand out what this wrote, so nothing outside a board frame (another route,
  another state, the board itself) is reachable even through a bug.

  WHO SEES WHAT. Not decided here. `writeMcpRows()` writes one `mcp_screens`
  row per (project, screen, device); RLS on that table runs
  `can_access_project()`, the board's own rule, as the person whose agent is
  asking (supabase/mcp-screens.sql). A screen on two boards gets two rows.

  CONTENT-ADDRESSED, like the review shots: a snapshot's name folds in the
  route's content hash AND the extractor's hash (extract.ts, sanitize.ts,
  src/dev, this file), so a push only re-extracts screens whose code moved, and
  tightening a rule re-extracts everything (which is what you want).

  Storage: the PRIVATE bucket `mcp-snapshots`:
    <name>.json          the snapshot
    <name>.webp          its screenshot, prices blanked
    <name>.assets.json   the asset objects it references (written last: "complete")
    assets/<sha>.<ext>   image/font bytes, shared by every snapshot using them
*/
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultLook, lookProject, screenViewport } from "../src/review/look";
import { screenSize, type ReviewProject } from "../src/review/model";
import { PROJECTS } from "../src/review/projects";
import { seededSrc, type ScreenSeed } from "../src/review-seed";
import { shotName } from "../src/review/shot-name";
import { leakHits, sanitizeValue, type LeakHit } from "../src/mcp/sanitize";
import type { Snapshot } from "../src/dev/extract";
import { storageFetch } from "./storage-fetch";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXTRACT_BUNDLE = path.join(APP, ".mcp-build", "extract.js");

const SUPABASE_URL = process.env.SHOTS_SUPABASE_URL?.replace(/\/+$/, "") ?? "";
const SERVICE_KEY = process.env.SHOTS_SERVICE_KEY ?? "";
const BUCKET = "mcp-snapshots";
/** Bump to re-extract every snapshot regardless of hashes. */
const MCP_GENERATION = 2;
/** Snapshot format; the MCP refuses a version it doesn't know. It reads 1
 *  and 2, so the snapshots still in the bucket answer until this run's
 *  re-extract replaces them. */
const FORMAT = 2;

/** Where snapshots go: the bucket, or a local folder (`--out <dir>/mcp`). */
export type McpStore = { outDir: string | null };

export type McpFrame = {
  project: string;
  screenId: string;
  device: "desktop" | "mobile";
  pageTitle: string;
  flowTitle: string;
  section: string | null;
  title: string;
  liveSrc: string;
  /** The route without the board's seed hash: what the row and snapshot show. */
  route: string;
  viewport: { w: number; h: number };
  name: string;
  /** Board order within the project, so the MCP lists screens as the board reads. */
  position: number;
};

/** The extractor and sanitizer are part of every snapshot's identity: a
 *  tightened rule must re-extract what it now forbids. */
function extractorHash(): string {
  const h = createHash("sha256");
  for (const f of ["src/dev/extract.ts", "src/mcp/sanitize.ts", "scripts/mcp-snapshots.ts"]) {
    h.update(fs.readFileSync(path.join(APP, f)));
  }
  for (const f of fs.readdirSync(path.join(APP, "src/dev")).sort()) {
    if (/\.ts$/.test(f)) h.update(fs.readFileSync(path.join(APP, "src/dev", f)));
  }
  return h.digest("hex").slice(0, 12);
}

function framesFor(project: ReviewProject, slug: string, versionOf: (src: string) => string, xhash: string): McpFrame[] {
  const out: McpFrame[] = [];
  const look = defaultLook(project);
  for (const device of ["desktop", "mobile"] as const) {
    const shown = lookProject(project, device, look);
    for (const page of shown.pages) {
      for (const flow of page.flows) {
        for (const screen of flow.screens) {
          if (screen.source.kind !== "url") continue;
          const liveSrc = seededSrc(screen.source.src, screen.source.seed as ScreenSeed | undefined);
          const live = screenViewport(shown, device, look.os, screen);
          const frame = device === "mobile" ? { w: screen.w!, h: screen.h! } : screenSize(shown, screen);
          const name = shotName(liveSrc, live.w, `${versionOf(liveSrc)}|${xhash}|f${FORMAT}`, 1000 + MCP_GENERATION);
          if (!name) continue;
          out.push({
            project: slug,
            screenId: screen.id,
            device,
            pageTitle: page.title,
            flowTitle: flow.title,
            section: flow.section ?? null,
            title: screen.title,
            liveSrc,
            route: liveSrc.split("#")[0],
            viewport: { w: live.w, h: Math.max(1, Math.round((frame.h * live.w) / frame.w)) },
            name,
            position: out.length,
          });
        }
      }
    }
  }
  return out;
}

/** Every frame of every live, unarchived board. An archived board is out of
 *  the MCP even for people who can still open it from the Archive folder. */
export async function mcpFrames(versionOf: (src: string) => string): Promise<McpFrame[]> {
  const boards = PROJECTS.filter((p) => typeof p.load === "function" && !p.archived);
  const xhash = extractorHash();
  const frames: McpFrame[] = [];
  for (const entry of boards) frames.push(...framesFor(await entry.load!(), entry.slug, versionOf, xhash));
  return frames;
}

/** The extractor bundle, or null when `npm run mcp:extract` didn't run. */
export function mcpBundle(): string | null {
  return fs.existsSync(EXTRACT_BUNDLE) ? fs.readFileSync(EXTRACT_BUNDLE, "utf8") : null;
}

// --- the bucket ----------------------------------------------------------------

const objectUrl = (name: string) => `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${name}`;
const authHeaders = () => ({ authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY });

async function exists(store: McpStore, name: string): Promise<boolean> {
  if (store.outDir) return fs.existsSync(path.join(store.outDir, name));
  try {
    return (await storageFetch(objectUrl(name), { method: "HEAD", headers: authHeaders() })).ok;
  } catch {
    return false;
  }
}

/** A snapshot is built when its `.assets.json` (written last) exists. */
export const mcpBuilt = (store: McpStore, name: string) => exists(store, `${name}.assets.json`);

async function readObject(store: McpStore, name: string): Promise<string | null> {
  if (store.outDir) {
    const p = path.join(store.outDir, name);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  }
  const res = await storageFetch(objectUrl(name), { headers: authHeaders() });
  if (res.ok) return res.text();
  if (res.status === 404 || res.status === 400) return null;
  throw new Error(`read ${name}: ${res.status} ${await res.text()}`);
}

async function put(store: McpStore, name: string, body: Buffer | string, contentType: string): Promise<void> {
  if (store.outDir) {
    const p = path.join(store.outDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
    return;
  }
  const res = await storageFetch(objectUrl(name), {
    method: "POST",
    headers: { ...authHeaders(), "content-type": contentType, "cache-control": "max-age=3600", "x-upsert": "true" },
    body: body as BodyInit,
  });
  if (!res.ok) throw new Error(`upload ${name}: ${res.status} ${await res.text()}`);
}

export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        await fn(items[i]);
      }
    }),
  );
}

// --- capture -------------------------------------------------------------------

const ASSET_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/gif": "gif",
  "image/avif": "avif",
  "font/woff2": "woff2",
  "font/woff": "woff",
  "video/mp4": "mp4",
};

/** The slice of a Playwright page this needs (playwright-core is imported
 *  dynamically by the job, so its types aren't in scope here). */
type McpPage = {
  addScriptTag(opts: { content: string }): Promise<unknown>;
  evaluate<R>(fn: () => R | Promise<R>): Promise<R>;
  screenshot(opts: { type: "png" }): Promise<Buffer>;
};

/** On success, the asset objects the snapshot references: the rows step
 *  needs them, and handing them over saves it a read per snapshot. */
export type McpCaptureResult = { blocked: LeakHit[] } | { blocked: null; assets: string[] };

/** Returns a function that turns an ALREADY SETTLED page into a snapshot. It
 *  rewrites the page (prices blanked), so the caller takes its own picture
 *  first. Throws on failure; a leak is a result, not a throw. */
export function createMcpCapture(opts: { store: McpStore; bundle: string; origin: string }) {
  const { store, bundle, origin } = opts;

  /** Asset URL (same-origin path) → stored object name, per run. */
  const assetObjects = new Map<string, Promise<string | null>>();
  const storeAsset = (pathname: string): Promise<string | null> => {
    let hit = assetObjects.get(pathname);
    if (!hit) {
      hit = (async () => {
        const res = await fetch(origin + pathname);
        if (!res.ok) return null;
        const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
        const ext = ASSET_EXT[type] ?? path.extname(pathname).slice(1).toLowerCase();
        if (!ext) return null;
        const bytes = Buffer.from(await res.arrayBuffer());
        const obj = `assets/${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`;
        if (!(await exists(store, obj))) await put(store, obj, bytes, type || "application/octet-stream");
        return obj;
      })().catch(() => null);
      assetObjects.set(pathname, hit);
    }
    return hit;
  };

  return async (page: McpPage, frame: McpFrame, toWebp: (png: Buffer) => Promise<Buffer>): Promise<McpCaptureResult> => {
    await page.addScriptTag({ content: bundle });
    // The board's own picture was taken first; this one is the screen alone,
    // without the reviewer's switcher floating over it.
    await page.evaluate(() => window.__rvdev!.hideChrome());
    await page.evaluate(() => window.__rvdev!.blankPrices());
    // One frame for the browser to paint the rewritten text.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const webp = await toWebp(await page.screenshot({ type: "png" }));
    const raw = (await page.evaluate(() => window.__rvdev!.snapshot())) as Snapshot;

    // Same-origin assets become stored objects; the agent gets a signed URL
    // for them from the MCP. Anything else keeps only its file name.
    const assetNames: string[] = [];
    const assets = [];
    for (const a of raw.assets) {
      let ref: string | null = null;
      let file = a.url;
      try {
        const u = new URL(a.url, origin);
        file = decodeURIComponent(u.pathname.split("/").pop() || u.pathname);
        if (u.origin === origin) ref = await storeAsset(u.pathname);
      } catch {
        // data: URIs and the like: no stored copy
      }
      if (ref) assetNames.push(ref);
      assets.push({ kind: a.kind, via: a.via, file, size: a.size, rendered: a.rendered, bytes: a.bytes, object: ref });
    }

    const json = JSON.stringify(sanitizeValue({ format: FORMAT, route: frame.route, device: frame.device, ...raw, assets }));
    const hits = leakHits(json);
    if (hits.length) return { blocked: hits };
    await put(store, `${frame.name}.webp`, webp, "image/webp");
    await put(store, `${frame.name}.json`, json, "application/json");
    // Written LAST: the rows step treats this file as "the snapshot is complete".
    const refs = [...new Set(assetNames)];
    await put(store, `${frame.name}.assets.json`, JSON.stringify(refs), "application/json");
    return { blocked: null, assets: refs };
  };
}

// --- rows ------------------------------------------------------------------------

/** What `mcp_screens` lists now: snapshot → its asset objects. Empty for a
 *  local store or when the read fails (then the bucket is asked instead). */
async function listedSnapshots(store: McpStore): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (store.outDir || !SUPABASE_URL || !SERVICE_KEY) return out;
  try {
    for (let from = 0; ; from += 1000) {
      const res = await storageFetch(`${SUPABASE_URL}/rest/v1/mcp_screens?select=snapshot,assets&order=snapshot`, {
        headers: { ...authHeaders(), range: `${from}-${from + 999}` },
      });
      if (!res.ok) break;
      const page = (await res.json()) as { snapshot: string; assets: string[] }[];
      for (const r of page) out.set(r.snapshot, r.assets);
      if (page.length < 1000) break;
    }
  } catch {
    // read as nothing known
  }
  return out;
}

/** Snapshot → asset list from the shards' `--mcp-status` files under `dir`. */
export function knownFromStatus(dir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!fs.existsSync(dir)) return out;
  const files = fs.statSync(dir).isDirectory() ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => path.join(dir, f)) : [dir];
  for (const f of files) {
    if (!f.endsWith(".json") || !fs.statSync(f).isFile()) continue;
    try {
      const s = JSON.parse(fs.readFileSync(f, "utf8")) as { snapshots?: Record<string, string[]> };
      for (const [name, assets] of Object.entries(s.snapshots ?? {})) out.set(name, assets);
    } catch {
      // a half-written status file knows nothing
    }
  }
  return out;
}

/** Replaces `mcp_screens` with what the board wants AND the bucket holds.
 *  Upsert-then-prune on a run id, so readers never see an empty table.
 *
 *  WHAT IS ALREADY KNOWN IS NOT READ AGAIN. A snapshot's asset list used to be
 *  read back from the bucket for every frame, six at a time (Storage answers a
 *  wider fan-out with 429): ~1,900 reads, ~10 minutes, longer than the job's
 *  whole allowance, so the job was cancelled after its last step. Two sources
 *  know most lists already: `known`, what this run's shards built (their
 *  `--mcp-status` files), and the rows the last run wrote (a name is the
 *  content hash and the bucket never deletes, so a listed snapshot is still
 *  complete). Only a name neither knows is read: a cancelled shard's uploads. */
export async function writeMcpRows(store: McpStore, frames: McpFrame[], known: Map<string, string[]> = new Map()): Promise<void> {
  const names = [...new Set(frames.map((f) => f.name))];
  const assetsOf = new Map<string, string[]>();
  for (const name of names) if (known.has(name)) assetsOf.set(name, known.get(name)!);
  if (assetsOf.size < names.length) {
    for (const [name, assets] of await listedSnapshots(store)) if (!assetsOf.has(name)) assetsOf.set(name, assets);
  }
  const unknown = names.filter((n) => !assetsOf.has(n));
  await mapLimit(unknown, 6, async (name) => {
    const body = await readObject(store, `${name}.assets.json`);
    if (body !== null) assetsOf.set(name, JSON.parse(body));
  });
  console.error(`mcp: ${names.length - unknown.length} snapshot lists known, ${unknown.length} read from the bucket`);
  const runId = new Date().toISOString();
  const rows = frames
    .filter((f) => assetsOf.has(f.name))
    .map((f) => ({
      project_slug: f.project,
      screen_id: f.screenId,
      device: f.device,
      page_title: f.pageTitle,
      flow_title: f.flowTitle,
      flow_section: f.section,
      title: f.title,
      route: f.route,
      viewport_w: f.viewport.w,
      viewport_h: f.viewport.h,
      snapshot: f.name,
      assets: assetsOf.get(f.name)!,
      run_id: runId,
      position: f.position,
    }));
  console.error(`mcp: ${rows.length}/${frames.length} frames have a snapshot`);
  if (store.outDir) {
    fs.mkdirSync(store.outDir, { recursive: true });
    fs.writeFileSync(path.join(store.outDir, "rows.json"), JSON.stringify(rows, null, 2));
    return;
  }
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error("mcp: set SHOTS_SUPABASE_URL and SHOTS_SERVICE_KEY");
  // A run that found nothing must not prune the table to nothing.
  if (!rows.length) throw new Error("mcp: no snapshots in the bucket, refusing to empty mcp_screens");
  const rest = `${SUPABASE_URL}/rest/v1/mcp_screens`;
  for (let i = 0; i < rows.length; i += 500) {
    const res = await storageFetch(`${rest}?on_conflict=project_slug,screen_id,device`, {
      method: "POST",
      headers: { ...authHeaders(), "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(rows.slice(i, i + 500)),
    });
    if (!res.ok) throw new Error(`upsert mcp_screens: ${res.status} ${await res.text()}`);
  }
  const prune = await storageFetch(`${rest}?run_id=neq.${encodeURIComponent(runId)}`, {
    method: "DELETE",
    headers: { ...authHeaders(), prefer: "return=minimal" },
  });
  if (!prune.ok) throw new Error(`prune mcp_screens: ${prune.status} ${await prune.text()}`);
}
