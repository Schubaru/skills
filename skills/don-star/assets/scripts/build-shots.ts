/*
  Builds the review board's PREBUILT PREVIEW SHOTS and uploads them to the
  public bucket every reviewer reads from (src/review/shot-store.ts).

    npx tsx scripts/build-shots.ts --out .shots        # local, no upload
    npx tsx scripts/build-shots.ts                     # build + upload
    npx tsx scripts/build-shots.ts --all               # ignore the index, reshoot everything
    npx tsx scripts/build-shots.ts --shard 2/4         # one of four parallel CI machines; no index
    npx tsx scripts/build-shots.ts --index-only        # shoot nothing; write the index from the bucket
    npx tsx scripts/build-shots.ts --no-mcp            # shots only, no MCP snapshots
    npx tsx scripts/build-shots.ts --mcp-rows          # shoot nothing; write mcp_screens from the bucket
    npx tsx scripts/build-shots.ts --mcp-rows --mcp-known <dir>   # … trusting the shards' status files

  IT ALSO TAKES THE MCP'S SNAPSHOTS (scripts/mcp-snapshots.ts),
  in the SAME page visit: the board's picture first, then the MCP's blanked
  picture and extract. One install, one build and one boot per screen serve
  both; the MCP once had its own job doing all of it a second time. The two are
  independent inside the visit: a failed or blocked MCP snapshot never costs a
  shot, and a failed shot never costs a snapshot. The MCP's outcome goes to
  `--mcp-status <file>`, which the workflow checks in its own step, so a leak
  turns that step red and the shots step stays green.

  WHY IT IS SHARDED. One runner shoots ~1.1 screens a second, and a full set is
  ~2,200: ~33 minutes against a 30-minute job ceiling, so every full reshoot
  was cancelled (six in a row on 2026-10-07). review-shots.yml runs the shoot
  as a matrix of machines, each taking every Nth missing name, then one job
  writes the index. Shards never write it: two would race and drop each other's
  names.

  WHY IT CHECKS THE BUCKET. The index only learns of a shot when a run writes
  it, so a cancelled run's uploads were invisible and the next run shot them
  all again. Names are content-addressed, so an object that EXISTS is a valid
  shot: every missing name is HEAD-checked first, and work a dead run banked
  is kept.

  WHY THIS EXISTS. Board captures used to be taken in the reviewer's own browser
  and kept only there, so every person, device and browser profile paid a full
  ~190-screen boot sweep of its own and nothing anyone warmed ever helped anyone
  else. This shoots each screen ONCE, on a push, for everybody.

  WHY IT CAN RUN LATE. Shots are a cache, not a build artifact — nothing about
  the deploy waits on them. A screen with no shot yet simply boots live in the
  board and self-captures, which is exactly how the whole board behaved before
  any of this existed. So the window between a push and this job finishing is a
  slower board, never a broken one.

  WHY IT IS USUALLY CHEAP. Names are content-addressed (shot-name.ts): a shot
  folds in the route's content hash, so only screens whose CODE moved get a new
  name, and only names missing from the bucket get shot. A typical push
  photographs a handful of screens. That is only true while the version hash
  stays narrow — see the shell-split note in vite-plugin-screen-versions.ts;
  if App.tsx ever goes back to being hashed whole, every push reshoots all ~390.
*/
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defaultLook, defaultOff, flaggedSrc, lookProject, screenOff, screenViewport } from "../src/review/look";
import { screenSize, type ReviewProject } from "../src/review/model";
import { PROJECTS } from "../src/review/projects";
import { seededSrc, type ScreenSeed } from "../src/review-seed";
import { SHOT_EXT, SHOT_INDEX_FILE, shotName, type ShotIndex } from "../src/review/shot-name";
import { computeScreenVersions } from "../src/review/vite-plugin-screen-versions";
import { storageFetch } from "./storage-fetch";
import { createMcpCapture, knownFromStatus, mapLimit, mcpBuilt, mcpBundle, mcpFrames, writeMcpRows, type McpFrame } from "./mcp-snapshots";
import type { LeakHit } from "../src/mcp/sanitize";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- arguments + environment ---------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const OUT_DIR = opt("out");
const FORCE_ALL = flag("all");
const LIMIT = Number(opt("limit") ?? 0) || Infinity;
const LANES = Number(opt("concurrency") ?? 6);
/** `--shard i/n` (1-based): this machine shoots every nth missing name. */
const SHARD = (() => {
  const m = /^(\d+)\/(\d+)$/.exec(opt("shard") ?? "");
  if (!m) return null;
  const [i, n] = [Number(m[1]), Number(m[2])];
  return i >= 1 && i <= n ? { i, n } : null;
})();
const INDEX_ONLY = flag("index-only");
const NO_MCP = flag("no-mcp");
const MCP_ROWS = flag("mcp-rows");
const MCP_STATUS = opt("mcp-status");
/** With `--mcp-rows`: the shards' `--mcp-status` files (a folder), so the rows
 *  step need not read back what they just built. */
const MCP_KNOWN = opt("mcp-known");
/** Shots between index checkpoints. */
const CHECKPOINT_EVERY = 200;

const SUPABASE_URL = process.env.SHOTS_SUPABASE_URL?.replace(/\/+$/, "") ?? "";
const SERVICE_KEY = process.env.SHOTS_SERVICE_KEY ?? "";
const BUCKET = process.env.SHOTS_BUCKET || "review-shots";
/** Folder inside the bucket. Keeps the index beside the shots it describes. */
const PREFIX = "shots";
/** Store generation — see shotName(). Bump it to rename (and therefore truly
 *  re-serve) every shot, which is the ONLY way past a year-long immutable
 *  cache. Needed when shots are WRONG rather than merely old: the content hash
 *  already covers code changes, and what it cannot see is time. */
const GENERATION = Number(process.env.SHOTS_GENERATION ?? "1") || 1;

const uploading = !OUT_DIR;
if (uploading && (!SUPABASE_URL || !SERVICE_KEY)) {
  console.error("build-shots: set SHOTS_SUPABASE_URL and SHOTS_SERVICE_KEY, or pass --out <dir>");
  process.exit(2);
}

/** Settle before the shutter: fonts, images and the page's own entrance
 *  animations. Matches SETTLE_MS in export-png.ts — a capture taken earlier is
 *  a half-played reveal, and this one is the picture everyone sees. */
const SETTLE_MS = 900;
const NAV_TIMEOUT_MS = 30_000;

// --- what to shoot -------------------------------------------------------------

type Shot = {
  name: string;
  project: string;
  title: string;
  /** Route with its mid-flow seed in the hash, exactly as a frame loads it. */
  liveSrc: string;
  /** The cache key's viewport width — 1440 or 390. */
  viewportW: number;
  /** CSS px the page is laid out at: the board's live viewport width, at this
   *  frame's own aspect, so the shot frames what the frame frames. */
  viewport: { w: number; h: number };
};

function shotsFor(project: ReviewProject, slug: string, versionOf: (src: string) => string | null): Shot[] {
  const out: Shot[] = [];
  // The DEFAULT look of each device view, through the board's own transform
  // (look.ts): the src a frame boots and the viewport it lays out at are what
  // name the shot, so they must be the board's to the byte — a `platforms`
  // board's phone frames carry `os=` at the phone's size, desktop /app
  // frames ask for the web surface. Any other pick boots live.
  const look = defaultLook(project);
  // And the default flags: a board that declares `flags` writes the OFF list into every
  // frame's src, so a viewer who never switched one asks for exactly this.
  const off = defaultOff(project);
  for (const device of ["desktop", "mobile"] as const) {
    const shown = lookProject(project, device, look);
    for (const page of shown.pages) {
      for (const flow of page.flows) {
        for (const screen of flow.screens) {
          if (screen.source.kind !== "url") continue;
          const src = flaggedSrc(screen.source.src, off, screenOff(off, flow, screen));
          const liveSrc = seededSrc(src, screen.source.seed as ScreenSeed | undefined);
          const version = versionOf(liveSrc);
          const live = screenViewport(shown, device, look.os, screen);
          // The frame the board draws, so the shot frames what the frame frames: on
          // mobile the transform sized the screen itself (the phone, or the stock
          // frame); on desktop its outer size, title bar included.
          const frame = device === "mobile" ? { w: screen.w!, h: screen.h! } : screenSize(shown, screen);
          const name = shotName(liveSrc, live.w, version, GENERATION);
          if (!name) continue;
          out.push({
            name,
            project: slug,
            title: screen.title,
            liveSrc,
            viewportW: live.w,
            viewport: { w: live.w, h: Math.max(1, Math.round((frame.h * live.w) / frame.w)) },
          });
        }
      }
    }
  }
  return out;
}

// --- the preview server --------------------------------------------------------

function startPreview(): Promise<{ port: number; stop: () => void }> {
  return new Promise((resolve, reject) => {
    // Bound to 127.0.0.1 explicitly: vite's default `localhost` can resolve to
    // ::1, and every page then fails with ERR_CONNECTION_REFUSED against a
    // server that is demonstrably up and printing its URL.
    // `detached` puts vite in its OWN process group, so stop() can kill the
    // group rather than just the `npx` wrapper. Killing npx alone leaves the
    // real vite process orphaned, holding the inherited stdio pipes — which
    // hung the CI job for 25 minutes AFTER all 388 shots had uploaded, and
    // ended a completely successful run as a red ✗ on the 30-minute timeout.
    // (It exited fine locally, so only CI ever showed it.)
    const child: ChildProcess = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", "0"], {
      cwd: APP,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" },
      detached: true,
    });
    let log = "";
    const timer = setTimeout(() => reject(new Error(`vite preview never came up:\n${log}`)), 60_000);
    const watch = (buf: Buffer) => {
      // ANSI stripped before matching: vite bolds the port itself, so the
      // escape codes land BETWEEN the colon and the digits and a plain regex
      // silently never matches — the run then dies on the 60s timeout with the
      // URL it was looking for printed right there in the error.
      log += buf.toString().replace(/\[[0-9;]*m/g, "");
      const m = log.match(/Local:\s+https?:\/\/[^:]+:(\d+)/);
      if (!m) return;
      clearTimeout(timer);
      // unref, or the child's open stdio pipes keep our event loop alive and
      // the script hangs after its last line instead of exiting.
      child.unref();
      resolve({
        port: Number(m[1]),
        stop: () => {
          // Negative pid = the whole group. Falls back to the plain kill if the
          // group is already gone, so stop() is always safe to call.
          try {
            if (child.pid) process.kill(-child.pid, "SIGTERM");
          } catch {
            child.kill();
          }
        },
      });
    };
    child.stdout?.on("data", watch);
    child.stderr?.on("data", watch);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`vite preview exited (${code}):\n${log}`));
    });
  });
}

// --- the bucket ----------------------------------------------------------------

const objectUrl = (name: string) => `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${PREFIX}/${name}`;
const publicUrl = (name: string) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${PREFIX}/${name}`;

async function readIndex(): Promise<Set<string>> {
  if (FORCE_ALL) return new Set();
  try {
    const res = uploading
      ? await storageFetch(`${publicUrl(SHOT_INDEX_FILE)}?t=${Date.now()}`)
      : ({ ok: fs.existsSync(path.join(OUT_DIR!, SHOT_INDEX_FILE)) } as Response);
    if (!res.ok) return new Set();
    const idx: ShotIndex = uploading
      ? await (res as Response).json()
      : JSON.parse(fs.readFileSync(path.join(OUT_DIR!, SHOT_INDEX_FILE), "utf8"));
    return new Set(idx.names ?? []);
  } catch {
    return new Set();
  }
}

/** The names, of those asked about, whose object is already in the bucket. */
async function existing(names: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  if (!names.length) return found;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(32, names.length) }, async () => {
      for (;;) {
        const name = names[next++];
        if (!name) return;
        if (!uploading) {
          if (fs.existsSync(path.join(OUT_DIR!, `${name}.${SHOT_EXT}`))) found.add(name);
          continue;
        }
        // A thrown fetch or a throttled/5xx answer is not "absent";
        // storageFetch retries it. Reading it wrong only costs a reshoot.
        try {
          const res = await storageFetch(publicUrl(`${name}.${SHOT_EXT}`), { method: "HEAD" });
          if (res.ok) found.add(name);
        } catch {
          // read as missing
        }
      }
    }),
  );
  return found;
}

async function put(name: string, body: Buffer | string, contentType: string, cacheControl: string): Promise<void> {
  const res = await storageFetch(objectUrl(name), {
    method: "POST",
    headers: {
      authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": contentType,
      "cache-control": cacheControl,
      // Re-runs (a retried job, a forced rebuild) must not fail on an object
      // that is byte-identical anyway — the name IS the content hash.
      "x-upsert": "true",
    },
    body: body as BodyInit,
  });
  if (!res.ok) throw new Error(`upload ${name}: ${res.status} ${await res.text()}`);
}

// --- main ----------------------------------------------------------------------

/** One page visit: a seeded route at one viewport, and what it owes. */
type Visit = {
  key: string;
  liveSrc: string;
  title: string;
  viewport: { w: number; h: number };
  /** The board shot this visit owes, if any. */
  shot: Shot | null;
  /** The MCP snapshot this visit owes, if any. */
  mcp: McpFrame | null;
};

/** What the MCP half of the run did; written to `--mcp-status`. */
const mcpStatus = {
  built: 0,
  failed: 0,
  blocked: [] as { screen: string; route: string; hits: LeakHit[] }[],
  /** Anything that stopped the MCP half outright (no extractor bundle, …). */
  problems: [] as string[],
  /** Snapshot name → its asset objects, for every snapshot built: the index
   *  job's rows step reads these instead of the bucket (`--mcp-known`). */
  snapshots: {} as Record<string, string[]>,
};

function writeMcpStatus(): void {
  for (const p of mcpStatus.problems) console.error(`mcp: ${p}`);
  for (const b of mcpStatus.blocked) {
    console.error(`  ⛔ ${b.screen} ${b.route}`);
    for (const h of b.hits) console.error(`      ${h.rule}: ${h.why}: …${h.excerpt}…`);
  }
  if (mcpStatus.blocked.length) {
    console.error("mcp: blocked snapshots were NOT uploaded. Fix the screen or the rule in src/mcp/sanitize.ts.");
  }
  if (MCP_STATUS) fs.writeFileSync(MCP_STATUS, JSON.stringify(mcpStatus, null, 2));
}

async function main() {
  const versions = computeScreenVersions(APP);
  const matchers = Object.keys(versions.routes)
    .map((p) => ({
      path: p,
      re: new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:\w+/g, "[^/]+").replace(/\*/g, ".*")}/?$`),
      specificity: p.replace(/:\w+/g, "").length,
    }))
    .sort((a, b) => b.specificity - a.specificity);
  // Same resolution the board uses (screen-versions.ts) — a shot named by a
  // different rule than the one that looks it up is a shot nobody ever finds.
  const versionOf = (liveSrc: string): string => {
    const pathname = liveSrc.split("#")[0].split("?")[0] || "/";
    for (const m of matchers) if (m.re.test(pathname)) return versions.routes[m.path];
    return versions.global;
  };

  const mcpStore = { outDir: OUT_DIR ? path.join(OUT_DIR, "mcp") : null };
  // The MCP's only writer of `mcp_screens`, run after every shard like the
  // index: it lists what the bucket holds, so a blocked screen drops out.
  if (MCP_ROWS) return writeMcpRows(mcpStore, await mcpFrames(versionOf), MCP_KNOWN ? knownFromStatus(MCP_KNOWN) : undefined);

  // Board projects only. A "flows" project has no `load` and no screens — its
  // canvas is a document in the database, and there is nothing here to shoot.
  const boards = PROJECTS.filter((p) => typeof p.load === "function");
  const wanted: Shot[] = [];
  for (const entry of boards) wanted.push(...shotsFor(await entry.load!(), entry.slug, versionOf));

  // Two projects can legitimately frame the same seeded route at the same
  // viewport; that is ONE shot, not two.
  const byName = new Map<string, Shot>();
  for (const s of wanted) if (!byName.has(s.name)) byName.set(s.name, s);

  const have = await readIndex();
  const indexed = new Set(have);
  // Uploaded but never indexed (a run cancelled before it wrote the index) is
  // still built: the name is the content hash. --all means reshoot regardless.
  const unindexed = [...byName.keys()].filter((n) => !have.has(n));
  const banked = FORCE_ALL ? new Set<string>() : await existing(unindexed);
  for (const n of banked) have.add(n);
  const missing = [...byName.values()].filter((s) => !have.has(s.name));

  // The MCP half. Anything that goes wrong here is recorded and the shots
  // carry on without it.
  const bundle = INDEX_ONLY || NO_MCP ? null : mcpBundle();
  if (!INDEX_ONLY && !NO_MCP && !bundle) {
    mcpStatus.problems.push("no .mcp-build/extract.js (`npm run mcp:extract`): no MCP snapshots this run");
  }
  const mcpByName = new Map<string, McpFrame>();
  if (bundle) {
    try {
      for (const f of await mcpFrames(versionOf)) if (!mcpByName.has(f.name)) mcpByName.set(f.name, f);
    } catch (err) {
      mcpStatus.problems.push(`listing MCP frames failed: ${(err as Error).message.split("\n")[0]}`);
    }
  }

  // Shots and snapshots of the same seeded route at the same viewport are ONE
  // visit: the expensive part (boot, mount, settle) happens once.
  const visits = new Map<string, Visit>();
  const visitOf = (liveSrc: string, viewport: { w: number; h: number }, title: string): Visit => {
    const key = `${liveSrc}|${viewport.w}x${viewport.h}`;
    let v = visits.get(key);
    if (!v) visits.set(key, (v = { key, liveSrc, title, viewport, shot: null, mcp: null }));
    return v;
  };
  for (const s of byName.values()) if (!indexed.has(s.name)) visitOf(s.liveSrc, s.viewport, s.title).shot = s;
  for (const f of mcpByName.values()) visitOf(f.liveSrc, f.viewport, f.title).mcp = f;

  // Every shard must cut the SAME list the same way, so the cut is over the
  // visits the INDEX lacks a shot for (plus every MCP frame), sorted — never
  // over what the bucket checks found. That set differs per machine (a shard
  // that starts a minute later sees the others' first uploads), so cutting it
  // shifted every Nth position: some names were shot twice, ~4% by nobody, run
  // after run (2026-10-14, 191 then 64 left "missing" by runs that reported
  // success). What is already built is skipped AFTER the cut, where it costs
  // nothing.
  const all = [...visits.values()].sort((a, b) => a.key.localeCompare(b.key));
  const mine = SHARD ? all.filter((_, k) => k % SHARD.n === SHARD.i - 1) : all;
  for (const v of mine) if (v.shot && have.has(v.shot.name)) v.shot = null;
  await mapLimit(
    mine.filter((v) => v.mcp),
    32,
    async (v) => {
      if (await mcpBuilt(mcpStore, v.mcp!.name)) v.mcp = null;
    },
  );
  const owed = mine.filter((v) => v.shot || v.mcp);
  const todo = INDEX_ONLY ? [] : owed.slice(0, LIMIT);
  const shotsTodo = todo.filter((v) => v.shot).length;
  const mcpTodo = todo.filter((v) => v.mcp).length;

  console.error(
    `build-shots: ${byName.size} shots wanted (${boards.length} board projects × 2 viewports), ` +
      `${byName.size - missing.length} already built` +
      (banked.size ? ` (${banked.size} found in the bucket, not the index)` : "") +
      `, ${missing.length} missing` +
      (bundle ? `; ${mcpByName.size} MCP snapshots wanted` : "") +
      (SHARD ? `; shard ${SHARD.i}/${SHARD.n} owes ${owed.filter((v) => v.shot).length} shots` : "") +
      (SHARD && bundle ? `, ${owed.filter((v) => v.mcp).length} snapshots` : "") +
      (todo.length < owed.length && !INDEX_ONLY ? `; ${todo.length} visits in this run (--limit)` : ""),
  );
  if (flag("dry-run")) {
    for (const v of todo) {
      const what = [v.shot && "shot", v.mcp && "mcp"].filter(Boolean).join("+");
      console.error(`  ${what.padEnd(8)} ${v.viewport.w}×${v.viewport.h}  ${v.liveSrc.split("#")[0]}`);
    }
    return;
  }
  if (OUT_DIR) fs.mkdirSync(OUT_DIR, { recursive: true });

  // A build server and a browser cost ~15s to start, so a run with nothing to
  // shoot (a docs-only push under __DS_APP_DIR__/, a re-run) skips straight to the
  // index — which still has to be written, since it is also what PRUNES names
  // that no screen wants any more.
  const built: string[] = [];
  // The index is checkpointed as the run goes, not only at the end: the job has
  // a 30-minute ceiling, and a run cancelled at 1900/2196 with the index unwritten
  // banked nothing, so every later run started again from zero.
  // A shard leaves the index to the job that runs after every shard.
  let saving: Promise<void> = Promise.resolve();
  const checkpoint = () =>
    SHARD ? undefined : (saving = saving.then(() => writeIndex(byName, have, built, versions)).catch(() => {}));
  if (todo.length) {
    if (!fs.existsSync(path.join(APP, "dist", "index.html"))) {
      console.error("build-shots: no dist/ — run `npm run build` first");
      process.exit(2);
    }
    await shootAll(todo, built, checkpoint, bundle ? { bundle, store: mcpStore } : null);
  }
  await saving;
  if (bundle) {
    console.error(
      `mcp: ${mcpStatus.built} built, ${mcpStatus.failed} failed, ${mcpStatus.blocked.length} blocked by the leak check` +
        (mcpTodo ? "" : " (none owed)"),
    );
  }
  writeMcpStatus();
  // A partial run is still a good run — the missing screens boot live and the
  // next push retries them. Only a total wipeout is worth failing CI over, and
  // only when there was a board's worth to wipe out: when the one or two shots
  // a run owed are the ones that failed, "every shot failed" is one broken
  // frame, not a broken board. 21d's frame rendered blank for a day
  // (2026-10-20) and, once it was the only work left, turned all four shards
  // red as if nothing could be shot. Each failed frame is its own named error
  // on the run instead (`annotateFailures`), so it is never silent either way.
  annotateFailures();
  if (shotsTodo && built.length === 0) {
    if (shotsTodo > LONE_FAILURES) {
      console.error("build-shots: every shot failed — not writing an index");
      process.exit(1);
    }
    console.error(
      `build-shots: the only ${shotsTodo} shot${shotsTodo === 1 ? "" : "s"} owed failed — ` +
        "a broken frame (named above), not a broken board; the run stays green",
    );
  }
  if (!SHARD) await writeIndex(byName, have, built, versions);
}

/** How many owed shots may ALL fail before the run is a wipeout rather than a
 *  broken frame or two. */
const LONE_FAILURES = 2;
/** Every shot this run failed to take, for `annotateFailures`. */
const shotFailures: { title: string; src: string; w: number; why: string }[] = [];

/** Each failed shot as its own named error on the GitHub run (a workflow
 *  command on stdout; outside Actions it is the plain line already printed).
 *  An annotation is listed on the run's summary without failing the step, so a
 *  frame that fails on every push is visible there, by name and route. */
function annotateFailures(): void {
  if (!process.env.GITHUB_ACTIONS) return;
  // Workflow-command escaping: %, CR and LF in the message; also , and : in a property.
  const msg = (t: string) => t.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const prop = (t: string) => msg(t).replace(/:/g, "%3A").replace(/,/g, "%2C");
  for (const f of shotFailures)
    console.log(`::error title=${prop(`review shot failed: ${f.title} (${f.w}px)`)}::${msg(`${f.src} — ${f.why}`)}`);
}

/** Boots the preview server + browser, makes every visit, and tears both down.
 *  Names of the shots that landed are pushed into `built`; the MCP's outcome
 *  goes to `mcpStatus`. */
async function shootAll(
  todo: Visit[],
  built: string[],
  checkpoint: () => void,
  mcp: { bundle: string; store: { outDir: string | null } } | null,
): Promise<void> {
  const { chromium } = await import(path.join(APP, "node_modules", "playwright-core", "index.mjs"));
  const { port, stop } = await startPreview();
  const origin = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();
  const capture = mcp ? createMcpCapture({ store: mcp.store, bundle: mcp.bundle, origin }) : null;
  // Playwright encodes PNG and JPEG only, and JPEG rings badly around UI type.
  // Chromium itself encodes WebP, so a scratch page does the conversion — the
  // same encoder the board's own in-browser captures use, and no native dep.
  // One scratch page PER LANE: a single shared one serialized every lane's
  // encode behind the others.
  const lanes = Math.max(1, Math.min(LANES, todo.length));
  const encoders = await Promise.all(Array.from({ length: lanes }, () => browser.newPage()));
  type Encoder = (typeof encoders)[number];

  const toWebp = (encoder: Encoder, png: Buffer): Promise<Buffer> =>
    encoder
      .evaluate(async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d")!.drawImage(img, 0, 0);
        return canvas.toDataURL("image/webp", 0.82).split(",")[1];
      }, png.toString("base64"))
      .then((b64: string) => Buffer.from(b64, "base64"));

  let done = 0;
  let failed = 0;
  const why = (err: unknown) => (err as Error).message.split("\n")[0];

  const visit = async (v: Visit, encoder: Encoder): Promise<void> => {
    const page = await browser.newPage({
      viewport: { width: v.viewport.w, height: v.viewport.h },
      // 1.5× matches CAPTURE_PIXEL_RATIO: enough that a bitmap still reads when
      // the board is zoomed near 100%, without doubling every file.
      deviceScaleFactor: 1.5,
    });
    try {
      try {
        const res = await page.goto(`${origin}${v.liveSrc}`, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
        if (res && res.status() >= 400) throw new Error(`HTTP ${res.status()}`);
        // Wait for PAINTED CONTENT, not networkidle: the network goes quiet once
        // before the SPA has mounted, and a shot taken there is a white rectangle
        // that then gets cached for everybody. No lazy part still loading either
        // (src/lib/pending.tsx): the viewer pill's text can arrive before the page.
        await page.waitForFunction(
          () => document.body?.innerText.trim().length > 0 && !document.querySelector("[data-rv-pending]"),
          null,
          { timeout: NAV_TIMEOUT_MS },
        );
        await page.evaluate(() => document.fonts?.ready);
        await page.waitForTimeout(SETTLE_MS);
      } catch (err) {
        // The page never came up: everything this visit owed fails, and stays
        // absent, so the board boots it live and the next job tries again.
        if (v.shot) {
          failed++;
          shotFailures.push({ title: v.title, src: v.liveSrc, w: v.viewport.w, why: why(err) });
        }
        if (v.mcp) mcpStatus.failed++;
        console.error(`  ✗ ${v.title} (${v.viewport.w}px): ${why(err)}`);
        return;
      }

      // The board's picture FIRST: the MCP half rewrites the page.
      if (v.shot) {
        try {
          const webp = await toWebp(encoder, await page.screenshot({ type: "png" }));
          if (OUT_DIR) fs.writeFileSync(path.join(OUT_DIR, `${v.shot.name}.${SHOT_EXT}`), webp);
          else await put(`${v.shot.name}.${SHOT_EXT}`, webp, "image/webp", "max-age=31536000, immutable");
          built.push(v.shot.name);
          if (built.length % CHECKPOINT_EVERY === 0) checkpoint();
        } catch (err) {
          failed++;
          shotFailures.push({ title: v.title, src: v.liveSrc, w: v.viewport.w, why: why(err) });
          console.error(`  ✗ ${v.title} (${v.viewport.w}px): ${why(err)}`);
        }
      }

      if (v.mcp && capture) {
        try {
          const r = await capture(page, v.mcp, (png) => toWebp(encoder, png));
          if (r.blocked) mcpStatus.blocked.push({ screen: `${v.mcp.project}/${v.mcp.screenId} (${v.mcp.device})`, route: v.mcp.route, hits: r.blocked });
          else {
            mcpStatus.built++;
            mcpStatus.snapshots[v.mcp.name] = r.assets;
          }
        } catch (err) {
          mcpStatus.failed++;
          console.error(`  ✗ mcp ${v.mcp.project}/${v.mcp.screenId} (${v.mcp.device}): ${why(err)}`);
        }
      }
    } finally {
      done++;
      if (done % 20 === 0) console.error(`  … ${done}/${todo.length}`);
      await page.close();
    }
  };

  let next = 0;
  await Promise.all(
    encoders.map(async (encoder) => {
      for (;;) {
        const v = todo[next++];
        if (!v) return;
        await visit(v, encoder);
      }
    }),
  );

  await browser.close();
  stop();
  console.error(`build-shots: ${built.length} shot, ${failed} failed`);
}

/** The index is the set of shots that SHOULD exist and do — not a running
 *  union. A name that drops out of the board (a deleted screen, a changed route
 *  hash) leaves the index even though its object lingers, so nothing keeps
 *  pointing at a screen that no longer exists. */
async function writeIndex(
  byName: Map<string, Shot>,
  have: Set<string>,
  built: string[],
  versions: ShotIndex["versions"],
): Promise<void> {
  const names = [...byName.keys()].filter((n) => have.has(n) || built.includes(n));
  // The route versions these names were built at ride along, so a board running
  // changed code (a branch on localhost) can still find main's picture of a
  // screen it changed and show it marked Outdated.
  const body = JSON.stringify({
    generatedAt: Date.now(),
    gen: GENERATION,
    names,
    versions: versions && { global: versions.global, routes: versions.routes },
  } satisfies ShotIndex);
  if (OUT_DIR) fs.writeFileSync(path.join(OUT_DIR, SHOT_INDEX_FILE), body);
  // Short max-age, and the ONLY mutable object here: a reviewer must see a new
  // shot within a minute of the job landing, while the shots themselves are
  // immutable and cached for a year.
  else await put(SHOT_INDEX_FILE, body, "application/json", "max-age=60");
  console.error(
    `build-shots: ${names.length}/${byName.size} in the index` +
      (OUT_DIR ? ` → ${OUT_DIR}` : ` → ${BUCKET}/${PREFIX}`),
  );
}

main().then(
  // Explicit, and not a formality: Playwright and the preview server both leave
  // handles that can outlive their own teardown, and a script that has finished
  // its work but never exits burns the job's whole timeout and then reports the
  // successful run as a failure. Exiting is the last thing this does.
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
