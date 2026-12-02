/*
  Review chrome (`data-review-chrome`: the scenario switcher, the viewer pill,
  a state pill) never reaches an MCP snapshot: not its picture, not its JSX,
  HTML, components, outline, classes or icons.

  Renders a small React screen with a switcher over it in Chromium, injects the
  extractor, and reads what the capture would.

    npx tsx src/dev/test/extract-chrome.test.ts
*/
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import type { Snapshot } from "../extract";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../../..");
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "extract-chrome-"));

await build({
  configFile: false,
  logLevel: "silent",
  root: APP,
  publicDir: false,
  resolve: { alias: { "@": path.join(APP, "src") } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    lib: { entry: path.join(HERE, "chrome-fixture.tsx"), formats: ["iife"], name: "chromeFixture", fileName: () => "fixture.js" },
    outDir: OUT,
    emptyOutDir: true,
    minify: false,
  },
});
const bundle = fs.readFileSync(path.join(OUT, "fixture.js"), "utf8");

const { chromium } = await import("playwright-core");
const browser = await chromium.launch();
let failed = 0;
const test = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}\n    ${(err as Error).message.split("\n").join("\n    ")}`);
  }
};

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.setContent(`<!doctype html><html><head><style>.fixed{position:fixed}.right-4{right:16px}.bottom-4{bottom:16px}.switcher-btn{padding:8px}.hero{padding:8px}</style></head><body><div id="root"></div></body></html>`);
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => !!document.querySelector("h1") && !!document.querySelector("[data-review-chrome]"));

  const hid = await page.evaluate(() => window.__rvdev!.hideChrome());
  const shown = await page.evaluate(() => getComputedStyle(document.querySelector("[data-review-chrome]")!).display);
  const snap = (await page.evaluate(() => window.__rvdev!.snapshot())) as Snapshot;
  const all = JSON.stringify(snap);

  await test("the picture: hideChrome takes the chrome off the screen", async () => {
    assert.equal(hid, 1);
    assert.equal(shown, "none");
  });

  await test("the screen is still there", async () => {
    assert.match(snap.jsx, /<Hero>/);
    assert.match(snap.jsx, /Weight care/);
    assert.match(snap.html, /Footer words/);
    assert.ok(snap.components.some((c) => c.components.includes("Hero")));
  });

  await test("no trace of the chrome anywhere in the snapshot", async () => {
    for (const needle of ["Review switcher", "Switcher", "Member state", "data-review-chrome", "switcher-btn"]) {
      assert.ok(!all.includes(needle), `snapshot still carries ${JSON.stringify(needle)}`);
    }
  });

  await test("not even as a hidden part: include_hidden cannot bring it back", async () => {
    for (const form of ["jsx", "jsxFull", "html"] as const) {
      const lines = snap[form].split("\n");
      for (const [a, b] of snap.marks[form].hidden) assert.ok(!lines.slice(a, b).join("\n").includes("Review switcher"));
    }
    assert.ok(!snap.components.some((c) => c.hidden && c.text?.includes("Review")));
  });
} finally {
  await browser.close();
  fs.rmSync(OUT, { recursive: true, force: true });
}

console.log(failed ? `${failed} failed` : "extract-chrome: all passed");
process.exit(failed ? 1 : 0);
