// npx tsx src/mcp/sanitize.test.ts — the MCP snapshot rules.
import assert from "node:assert/strict";
import { blankPriceText, isSplitFigure, leakHits, sanitizeValue } from "./sanitize";

let n = 0;
const test = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`ok ${n} - ${name}`);
};

test("dollar figures blank, in every shape the extractor prints", () => {
  assert.equal(blankPriceText("$49/mo"), "$XX/mo");
  assert.equal(blankPriceText("From $1,299.00 today"), "From $XX today");
  assert.equal(blankPriceText("$\n          230"), "$\n          XX");
  assert.equal(blankPriceText('<sup>$</sup><span class="x">49</span>'), '<sup>$</sup><span class="x">XX</span>');
});

test("discount percentages blank; other percentages stay", () => {
  assert.equal(blankPriceText("20% off your plan"), "XX% off your plan");
  assert.equal(blankPriceText("Save 15% today"), "Save XX% today");
  assert.equal(blankPriceText("15% of users"), "15% of users");
});

test("a lone figure after a $ text node is a split price", () => {
  assert.equal(isSplitFigure("Total $", "49"), true);
  assert.equal(isSplitFigure("$", "Aug 12"), false);
});

test("price-keyed numbers lose their value in props, JSON and JSX", () => {
  const out = sanitizeValue({ props: { price: 49, count: 3 }, jsx: "<Row price={49} step={2} />" });
  assert.deepEqual(out.props, { price: null, count: 3 });
  assert.equal(out.jsx, "<Row price={null} step={2} />");
});

test("the leak check catches internals", () => {
  const rules = (s: string) => leakHits(s).map((h) => h.rule);
  assert.deepEqual(rules("see Decision 41 for why"), ["decision"]);
  assert.deepEqual(rules("src/lib/pricing.ts"), ["repo-path"]);
  assert.deepEqual(rules("/checkout#rv-seed=abc"), ["board"]);
  assert.deepEqual(rules('"x":"$49"'), ["price"]);
  assert.deepEqual(rules('{"price":49}'), ["price-key"]);
});

test("a sanitized snapshot passes; ordinary copy is not a leak", () => {
  const raw = { jsx: "<Card>\n  $\n    249\n  <Row price={49} />\n</Card>", html: "<span>$</span><b>230</b> Save 20%" };
  assert.deepEqual(leakHits(JSON.stringify(sanitizeValue(raw))), []);
  assert.deepEqual(leakHits(JSON.stringify({ text: "Your plan renews Aug 12. Step 2 of 5." })), []);
});

console.log(`\n${n} passed`);
