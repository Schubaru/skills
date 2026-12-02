/*
  What a screen snapshot may say before it leaves for the MCP.

  The hosted MCP (api/mcp.ts) serves PRE-EXTRACTED snapshots of board frames to a person's
  coding agent. Two rules decide what those snapshots may carry, and both live here so the
  extractor (in the page), the snapshot job (in Node) and the tests read one definition:

  1. PRICES ARE BLANKED. Prototype figures are often not final, so no figure leaves in a
     snapshot: every dollar amount becomes "$XX", every price-keyed prop loses its number, every
     "20% off" loses its percentage. Blanking runs twice: on the page's text nodes before the
     screenshot (so the picture agrees with the code), then over the whole JSON.
  2. NOTHING INTERNAL. `leakHits()` is the gate: a snapshot with any hit is never uploaded and
     fails the job, so a person decides. It looks for the team's own reasoning (decision logs,
     a wiki, repo paths), for board internals (seeds, board files), for secrets, for any price
     that survived blanking, and for the project's own never-ship words (MCP_NEVER_SHIP in
     src/review-options.ts: a client codename, a competitor the screens were modeled on).

  Component names come through as written (agents rebuild from them), except the renames in
  MCP_RENAME (review-options.ts), applied in identifiers only.

  Pure functions, no DOM types beyond what a string needs: this file is bundled into the
  injected extractor AND imported by the Node job.
*/
import { MCP_NEVER_SHIP, MCP_RENAME } from "../review-options";

/** "$49", "$1,299.00", "-$20", and a figure SPLIT from its sign by
 *  whitespace or markup: the JSX view prints `$` and `{price}` as separate
 *  text lines, and the HTML as `<sup>$</sup><span>49</span>`. What sits
 *  between the sign and the digits is kept; only the digits go. */
const DOLLAR = /\$((?:\s|<[^>]*>)*)\d[\d,]*(?:\.\d+)?/g;
/** "20% off", "save 15%", "15% discount". Any other percentage is left alone. */
const PERCENT_OFF = /\b\d{1,3}(?:\.\d+)?\s?%\s(?=off\b|discount\b|savings?\b)/gi;
const SAVE_PERCENT = /\b(save|saving|discount of)\s+\d{1,3}(?:\.\d+)?\s?%/gi;

export const BLANK_PRICE = "$XX";
export const BLANK_PERCENT = "XX%";

/** Keys whose numeric value is a price wherever they appear (props, JSON). */
export const PRICE_KEY = /(price|amount|total|cost|fee|msrp|saving|discount|copay|charge|subtotal|perMonth|monthly)/i;

export function blankPriceText(s: string): string {
  return s
    .replace(DOLLAR, (_m, between: string) => `$${between}XX`)
    .replace(PERCENT_OFF, BLANK_PERCENT + " ")
    .replace(SAVE_PERCENT, (_m, word: string) => `${word} ${BLANK_PERCENT}`);
}

/** A text node that is ONLY a number right after a "$" in the previous text
 *  node: `<span>$</span><span>49</span>`. */
export function isSplitFigure(prevText: string, text: string): boolean {
  return /\$\s*$/.test(prevText) && /^\s*\d[\d,]*(?:\.\d+)?\s*$/.test(text);
}

/** Price-keyed values inside a serialized string: `"attPrice":49` (JSON props)
 *  and `price={49}` (rendered JSX). */
function blankPriceKeys(s: string): string {
  return s
    .replace(/"(\w+)"\s*:\s*-?\d+(?:\.\d+)?/g, (m, key: string) => (PRICE_KEY.test(key) ? `"${key}":null` : m))
    .replace(/\b(\w+)=\{\s*-?\d+(?:\.\d+)?\s*\}/g, (m, key: string) => (PRICE_KEY.test(key) ? `${key}={null}` : m));
}

/** Names rewritten in identifiers only: component names and class names, case kept. The bare
 *  word in screen copy is NOT rewritten; list it in MCP_NEVER_SHIP so a person decides. */
const COMPETITOR_NAMES: [RegExp, string][] = MCP_RENAME;

/** A demo link's review seed (hrefs that carry `#rv-seed=`): board
 *  internals, and nothing an agent needs to build the screen. */
const SEED_FRAGMENT = /#rv-seed=[^\s"'<>\\]*/g;

export function neutralizeNames(s: string): string {
  let out = s.replace(SEED_FRAGMENT, "");
  for (const [re, to] of COMPETITOR_NAMES) {
    out = out.replace(re, (m) => (m[0] === m[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to));
  }
  return out;
}

/** Every string in a JSON-able value, blanked and neutralized. Keys that are
 *  price-shaped lose numeric values too. */
export function sanitizeValue<T>(value: T): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") return neutralizeNames(blankPriceKeys(blankPriceText(v)));
    if (typeof v === "number") return key && PRICE_KEY.test(key) ? null : v;
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[neutralizeNames(k)] = walk(x, k);
      return out;
    }
    return v;
  };
  return walk(value) as T;
}

export type LeakRule = { id: string; re: RegExp; why: string };

/** The denylist. A hit anywhere in a snapshot's JSON stops that snapshot. */
export const LEAK_RULES: LeakRule[] = [
  { id: "decision", re: /\bDecision(?:\s+Log)?\s*#?\s*\d+/i, why: "cites a decision log" },
  { id: "wiki", re: /\bwiki\//i, why: "points into the wiki" },
  { id: "claude-md", re: /CLAUDE\.md/i, why: "names an internal doc" },
  { id: "md-path", re: /\b[\w-]+\.md\b/, why: "names a markdown file" },
  { id: "repo-path", re: /\b(?:src|__DS_APP_DIR__|scripts|supabase|docs)\/[\w./-]+\.(?:tsx?|mjs|sql|json|py)\b/, why: "names a repo file" },
  { id: "board", re: /rv-seed|review-board|review-triage|screen-versions\.json/i, why: "carries board internals" },
  { id: "secret", re: /service_role|\b(?:sk|rk)_(?:live|test)_\w+|GATE_SECRET/i, why: "looks like a secret" },
  { id: "price", re: /\$(?:\s|<[^>]*>|\\n)*\d/, why: "a price survived blanking" },
  { id: "price-key", re: /"\w*(?:[pP]rice|[aA]mount|[tT]otal|[cC]ost|[fF]ee|[mM]srp|[cC]opay)\w*"\s*:\s*-?\d/, why: "a price-keyed number survived blanking" },
  ...MCP_NEVER_SHIP.map((r, i) => ({ id: `project-${i + 1}`, re: r.re, why: r.why })),
];

export type LeakHit = { rule: string; why: string; excerpt: string };

export function leakHits(serialized: string): LeakHit[] {
  const hits: LeakHit[] = [];
  for (const rule of LEAK_RULES) {
    const m = rule.re.exec(serialized);
    if (!m) continue;
    const at = m.index;
    hits.push({
      rule: rule.id,
      why: rule.why,
      excerpt: serialized.slice(Math.max(0, at - 40), at + m[0].length + 40).replace(/\s+/g, " "),
    });
  }
  return hits;
}
