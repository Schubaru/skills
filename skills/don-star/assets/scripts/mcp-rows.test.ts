/*
  The rows step trusts what the shards already said they built, and reads the
  bucket only for what nobody knows (the job ran out of time
  reading ~1,900 asset lists back one by one).

    npx tsx scripts/mcp-rows.test.ts
*/
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { knownFromStatus, writeMcpRows, type McpFrame } from "./mcp-snapshots";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-rows-"));
const store = { outDir: path.join(tmp, "mcp") };
fs.mkdirSync(store.outDir, { recursive: true });

const frame = (name: string, screenId: string): McpFrame => ({
  project: "storefront",
  screenId,
  device: "mobile",
  pageTitle: "Site",
  flowTitle: "Weight",
  section: null,
  title: screenId,
  liveSrc: `/shop/${screenId}`,
  route: `/shop/${screenId}`,
  viewport: { w: 390, h: 844 },
  name,
  position: 0,
});

let failed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}\n    ${(err as Error).message}`);
  }
};

try {
  // Shard status files as the artifacts land: one folder per shard.
  for (const [shard, snapshots] of [
    [1, { "snap-a": ["assets/a.png"] }],
    [2, { "snap-b": [] }],
  ] as const) {
    fs.mkdirSync(path.join(tmp, "status", `mcp-status-${shard}`), { recursive: true });
    fs.writeFileSync(path.join(tmp, "status", `mcp-status-${shard}`, "mcp-status.json"), JSON.stringify({ built: 1, failed: 0, blocked: [], problems: [], snapshots }));
  }
  fs.writeFileSync(path.join(tmp, "status", "half-written.json"), "{");

  await test("knownFromStatus reads every shard's file and shrugs off a broken one", () => {
    const known = knownFromStatus(path.join(tmp, "status"));
    assert.deepEqual(Object.fromEntries(known), { "snap-a": ["assets/a.png"], "snap-b": [] });
    assert.equal(knownFromStatus(path.join(tmp, "nowhere")).size, 0);
  });

  await test("a known snapshot is listed without a read; an unknown one is read; a missing one is left out", async () => {
    // snap-c was uploaded by a shard whose status never arrived; snap-d was never built.
    fs.writeFileSync(path.join(store.outDir, "snap-c.assets.json"), JSON.stringify(["assets/c.webp"]));
    // No file for snap-a: if it were read, it would drop out.
    const frames = [frame("snap-a", "a"), frame("snap-b", "b"), frame("snap-c", "c"), frame("snap-d", "d")];
    await writeMcpRows(store, frames, knownFromStatus(path.join(tmp, "status")));
    const rows = JSON.parse(fs.readFileSync(path.join(store.outDir, "rows.json"), "utf8")) as { screen_id: string; assets: string[] }[];
    assert.deepEqual(
      rows.map((r) => [r.screen_id, r.assets]),
      [
        ["a", ["assets/a.png"]],
        ["b", []],
        ["c", ["assets/c.webp"]],
      ],
    );
  });

  await test("with nothing known it still reads the bucket, as before", async () => {
    fs.writeFileSync(path.join(store.outDir, "snap-a.assets.json"), JSON.stringify(["assets/a.png"]));
    await writeMcpRows(store, [frame("snap-a", "a"), frame("snap-d", "d")]);
    const rows = JSON.parse(fs.readFileSync(path.join(store.outDir, "rows.json"), "utf8")) as { screen_id: string }[];
    assert.deepEqual(rows.map((r) => r.screen_id), ["a"]);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `${failed} failed` : "mcp-rows: all passed");
process.exit(failed ? 1 : 0);
