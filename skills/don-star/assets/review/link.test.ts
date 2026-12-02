// npx tsx src/review/link.test.ts — a frame's link names device, flags and seed.
import assert from "node:assert/strict";
import { devicesFor, frameDevice, frameLink, pinOff } from "./link";
import { NONE } from "../review-flags";

// Every route follows the device pick by default (APP_PATHS = /^\//).
assert.deepEqual(devicesFor("/checkout?step=2"), ["web", "ios", "android"]);
assert.equal(frameDevice("/checkout", "android"), "android");
assert.equal(frameDevice("/checkout?os=responsive", "android"), "web");
assert.equal(frameDevice("/checkout?os=ios", null), "ios");

// Flags are always named, empty meaning all on, so the opener's saved switches never decide.
assert.equal(pinOff("/a#x", NONE), "/a?off=#x");

// The whole state: device, flags, then the seed after the hash.
const link = frameLink("/checkout?step=2", { device: "ios", off: NONE, origin: "https://x.test" });
assert.equal(link, "https://x.test/checkout?step=2&os=ios&off=");

console.log("link ok");
