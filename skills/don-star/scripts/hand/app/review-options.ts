// What the review harness knows about THIS app. Project state: install.sh writes it once and
// `--force` never overwrites it. Every option is optional; the defaults leave the feature off.
import type { FlagDef } from "./review-flags";

/** FEATURE FLAGS the team can switch off on the board to see the app without a feature. Add an
 *  entry, wrap the feature's UI in <Feature flag="…"> (src/review-flags.ts), mark screens that
 *  exist only for it with `requires`, and list its key in the project's `flags` (review.config.tsx)
 *  so the board's Features pill shows it. */
export const FLAGS: FlagDef[] = [
  // { key: "newCheckout", label: "New checkout", description: "The one-page checkout. Off: the three-step one.", default: true },
];

/** Flags a link may switch OFF but never back on: once a viewer has one off, only their own
 *  switch or a link naming it in `?on=` brings it back. For a change some reviewers dislike. */
export const STICKY_OFF: string[] = [];

/** Flags that stay off until the viewer's own switch or `?on=` names them. Use for a flag
 *  added after people already have saved settings and shared links. */
export const OPT_IN: string[] = [];

/** The one flag an admin can set On or Off per person, per domain, or for everyone
 *  (Manage access → Users). Usually a STICKY_OFF flag too. Null hides the control. */
export const ASSIGNABLE_FLAG: string | null = null;

/** Routes whose frames follow the board's device pick (Responsive · iPhone · Android): an iPhone
 *  or Android pick sizes the frame to that phone and writes `os=ios|android` onto its URL, which
 *  your app may read with `usePlatform()` (src/review-device.ts) to wear that phone's chrome.
 *  Null: every frame is Responsive only. */
export const APP_PATHS: RegExp | null = /^\//;

/** A demo persona your app reads from the URL (`?<param>=<id>`), or null. A frame link to an
 *  app path that names none carries the default, so the link opens as the frame shows it. */
export const PERSONA: { param: string; default: string } | null = null;

/** Your component catalog, if the app has one: dev mode links a tapped component to its page
 *  (`<base>/<slug>`) and the board's ⋯ menu links the catalog. Tag a component with
 *  `docsPage(Component, "slug")` from src/review-docs.ts. Null hides both. */
export const DOCS: { base: string; components: { slug: string; name: string }[] } | null = null;

/** THE HOSTED MCP (api/mcp.ts) serves board screens to coding agents. A snapshot containing any
 *  of these is never uploaded and fails the CI job, so a person decides (src/mcp/sanitize.ts).
 *  For a client codename, a competitor the screens were modeled on, an internal team name. */
export const MCP_NEVER_SHIP: { re: RegExp; why: string }[] = [
  // { re: /\bprojectfalcon\b/i, why: "names the internal codename" },
];

/** Renames applied to component and class NAMES only (`[/acme(?=[A-Z_-])/gi, "alt"]` turns
 *  `AcmeIntake` into `AltIntake`), so an agent still gets a stable name to talk about. */
export const MCP_RENAME: [RegExp, string][] = [];
