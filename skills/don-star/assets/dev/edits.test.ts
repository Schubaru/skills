// npx tsx src/dev/edits.test.ts — the px→class mapping and the class rewrite the commit relies on.
import assert from "node:assert/strict";
import { applyClasses, colorClass, radiusClass, removePattern, sizeClass, spacingClass, widthClass, type Scales } from "./edits";

const scales: Scales = {
  radius: [
    { name: "none", px: 0 }, { name: "sm", px: 4 }, { name: "lg", px: 8 }, { name: "xl", px: 12 },
    { name: "field", px: 16 }, { name: "2xl", px: 16 }, { name: "card", px: 24 }, { name: "3xl", px: 24 }, { name: "full", px: 9999 },
  ],
  shadow: [], insetShadow: [], blur: [], text: [{ name: "sm", px: 14 }, { name: "base", px: 16 }], weight: [], tracking: [], leading: [],
  colors: [{ name: "primary", hex: "#000229", family: "semantic" }, { name: "gray-100", hex: "#f6f6f8", family: "gray" }],
  families: ["primary", "gray"],
};

assert.equal(radiusClass(12, scales), "rounded-xl");
assert.equal(radiusClass(16, scales), "rounded-field", "the project's name over the size ladder");
assert.equal(radiusClass(24, scales, "tl"), "rounded-tl-card");
assert.equal(radiusClass(13, scales), "rounded-[13px]");
assert.equal(radiusClass(9999, scales), "rounded-full");
assert.equal(radiusClass(0, scales), "rounded-none");

assert.equal(spacingClass("p", 16), "p-4");
assert.equal(spacingClass("px", 52), "px-13");
assert.equal(spacingClass("gap", 6), "gap-1.5");
assert.equal(spacingClass("p", 13), "p-[13px]");
assert.equal(sizeClass("w", "fill", 0), "w-full");
assert.equal(sizeClass("w", "hug", 0), "w-fit");
assert.equal(sizeClass("h", "fixed", 50), "h-[50px]");
assert.equal(widthClass("border", 1), "border");
assert.equal(widthClass("ring", 3), "ring-[3px]");
assert.equal(colorClass("bg", "gray-100", 50), "bg-gray-100/50");
assert.equal(colorClass("text", "primary"), "text-primary");

const radius = removePattern("radius", scales);
assert.ok(radius.test("rounded-full") && radius.test("rounded-tl-xl") && !radius.test("round"));
const fill = removePattern("fill", scales);
assert.ok(fill.test("bg-gray-100") && fill.test("bg-primary/50") && fill.test("bg-white"));
assert.ok(!fill.test("bg-linear-to-r") && !fill.test("bg-cover"), "a gradient or an image is not a fill colour");
const stroke = removePattern("stroke", scales);
assert.ok(stroke.test("border") && stroke.test("border-gray-200") && stroke.test("border-2") && stroke.test("ring-1") && stroke.test("outline-2"));
assert.ok(!stroke.test("border-t") && !stroke.test("border-x-2") && !stroke.test("ring-offset-2"));
const text = removePattern("fontSize", scales);
assert.ok(text.test("text-sm") && text.test("text-[17px]") && !text.test("text-gray-800") && !text.test("text-center"));
const color = removePattern("textColor", scales);
assert.ok(color.test("text-gray-800") && color.test("text-primary") && !color.test("text-sm") && !color.test("text-center"));

assert.equal(applyClasses("a  rounded-full b", ["rounded-full"], ["rounded-xl"]), "a b rounded-xl");
assert.equal(applyClasses("a b", [], ["b", "c"]), "a b c", "no duplicates");
console.log("edits ok");
import { alphaOf } from "./edits";
assert.equal(alphaOf("rgb(0, 2, 41)"), 100);
assert.equal(alphaOf("rgba(0, 2, 41, 0.5)"), 50);
assert.equal(alphaOf("rgb(0 2 41 / 0.25)"), 25);
assert.equal(alphaOf("rgba(0, 0, 0, 0)"), 0);
assert.equal(alphaOf("transparent"), 0);
console.log("alpha ok");
