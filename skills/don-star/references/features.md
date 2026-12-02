# What the board does (feature inventory)

Everything install.sh puts in an app, by subsystem, with the file that owns it
and the storage key / URL param / table it uses. Read this when a reviewer asks
"can the board do X?", when explaining the board to a team, or before touching
a subsystem. Keys are `rv:<slug>:…` in localStorage unless noted.

## 1. Canvas
- A pan/zoom board; each page lays its flows out as horizontal lanes of screens
  (`layout.ts`, prefix sums so mixed sizes line up). Root: `ReviewApp` in `app.tsx`.
- **Every `url` screen is the real route** in a same-origin iframe, laid out at
  a live viewport (desktop 1440×900, mobile 390×844 — `LIVE_VIEWPORTS`,
  overridable via `project.viewports`) and scaled into the frame (`frame.tsx`).
- Device switcher in the toolbar: mobile (default) / desktop; `device:"phone"` on a
  screen keeps it a phone frame in desktop mode. Key `device`. On a board whose
  project sets `platforms`, the Features pill adds the **device control**
  (§22): Responsive · iPhone · Android.
- Seeded mid-flow states ride in the frame's own URL hash (`#rv-seed=…`) and are
  applied inside the frame before first render (`review-seed.ts`).
- Consecutive flows sharing `Flow.section` render under one band.
- Click a flow header to select the lane; hold and drag to move it (`layout` key).
  Click a screen to ring it; double-click opens it in Single page.
- Below `LIVE_SCALE = 0.55` a frame paints its cached bitmap; **Go live** in the
  frame header boots it. A "Live" badge marks real pages; a skeleton shows while
  booting; an "app unreachable" probe runs once per session.
- Per-page camera (`viewports`, debounced), last page (`page`), last mode (`mode`).
- Background warmer captures every url screen on every page; off-page screens wait.
- Right-click menu: Chat, reactions, Inspect (dev mode on that element), Open in
  single page, Copy link to this screen, Open live page, Zoom to fit.
- Toolbar hints self-dismiss (6 s); a `once` hint is remembered per tab.
- Chrome is deliberately quiet: a thin header, sliding switches, and a sidebar
  the reviewer can drag to resize (width remembered).

## 2. Single page (slides)
- One screen at reading size, the stage frame fully interactive (`slides.tsx`).
- Prev/next, ← → ↑ ↓ and J/K step through the page; slide changes use a View
  Transition (skipped under reduced motion or on hidden tabs).
- Zoom relative to fit (0.25–4); ⌘-wheel and Safari pinch zoom, plain wheel scrolls
  the page inside the frame, ctrl-wheel inside the frame is forwarded out.
- **Walk-following:** `frame.tsx` hooks `pushState`/`replaceState`/`popstate` inside
  the stage frame and `nav.ts` maps the new URL back to a screen (subset param
  match, current page preferred, most-specific wins, null when ambiguous). Sidebar,
  header and URL follow a real click-through without remounting the frame.
- Pins anchor in content coordinates (scroll included); an off-screen pin parks at
  the edge and selecting its thread scrolls it back.
- Download exports the stage's booted iframe as-is — the state you walked into.

## 3. Flow view (third modality)
- The page drawn as authored branch lanes with labelled arrows; read-only
  (`flow-view.tsx`, `flow-graph.ts`). Appears only when `page.branchLanes` exists.
- Layered layout per lane; unauthored flows fall back to chains; "Not placed yet"
  lists missing screens; bad edges and cycles are reported, never blocking.
- Node badges: open-thread count + unread flag; click jumps to the newest thread.
  Camera key `flowview:<pageId>:<device>`.

## 4. Comments and threads
- `CommentThread { id, anchor, author, body, at, resolved, replies[], image?, meta?,
  authorEmail?, authorId?, mentions? }`; anchor is `screen(screenId,dx,dy)` (travels
  with the lane) or `world(x,y,pageId)` (`model.ts`).
- **C** toggles comment mode; a capture layer takes clicks; a click drops a pin.
  Pins are teardrops; drag past 4 px moves one; agent pins are tinted; a read pin
  recedes (`comments-ui.tsx`).
- Offline, the first comment asks for a name once (`reviewer` key); signed in,
  the gate already required a display name. Enter sends, Shift+Enter newlines.
- Thread popover: draggable, replies, per-reply delete, resolve/reopen (resolve is an
  archive flag, never a delete), delete thread (confirmed; remembered for the
  session so realtime can't resurrect it), copy link.
- Attachments: pick or paste an image; downscaled to 1600 px, inline data URL.
- **Agents comment like people:** an author starting with `/` is an agent
  (`isAgent`); `meta {command, files, verified}` renders as a provenance byline.
  Agents never receive email and never appear in presence or share suggestions.
- **@mentions:** `@` opens a picker over the people directory (minus yourself, six
  rows, ↑↓ Enter/Tab Esc). The body keeps plain `@Name`; verified emails go in
  `mentions[]`, and only those notify.
- **Copy link** → `?project=<slug>&page=<id>&thread=<id>` (the link names its
  board). `?thread=` is one-shot: forces canvas, reveals the thread even if
  resolved, opens it, pans to it, then drops the param. On a shared board it
  **waits for the database's comments** before giving up on the id, and pans even
  when the page is already open.
- **Pins follow their element between Web and phone** (`pin-target.ts`,
  `pin-lookups.ts`): a pin records the element under it (`anchor.target`: a
  selector path plus its text and its position inside that element) and the frame
  width it was made at (`fw`). On another device the pin re-finds that element and
  sits on it; with no element recorded it falls back to proportional placement.
  Comments also record the page they were made on.
- **Comments on the live pages** (`live-pages.ts`, `live-layer.tsx`,
  `viewer-control.tsx`): on any of the app's own pages, outside the board, a corner
  control has **Comment**. A comment made there is stored once (slug `live-pages`,
  `screenId "@page:<path>[?s=<step>]"`) and shows on every board frame of that same
  page (path plus `?s=` step; other params ignored), and back on the page whenever
  comment mode is on. `?comments=1` opens a page in comment mode; `?comments=<id>`
  also opens that thread. A page no frame shows keeps its comments in the sidebar of
  every board that frames its first path segment.
- **Typing is never interrupted:** a comment field keeps its keys until the reviewer
  leaves it, a frame booting in the background doesn't steal focus
  (`keep-focus.ts`), and the reply box shrinks back after a send.
- **Per-person read state:** unread = last activity newer than your `seen` and the
  newest actor isn't you. Offline key `reads:<email|local>`; online table
  `review_thread_reads`. Opening a thread marks it read; unread dots show in the
  sidebar, on pins and on Flow badges.
- Sync (`store.ts`, `db.ts`): online → `review_threads` + realtime channel
  `review_threads:<slug>`, mirrored to `comments`; committed agent replies in the
  JSON are delta-merged up. Offline → localStorage seeded from the board file.
- The committed snapshot (`buildSnapshot`) strips every email. Dev autosave POSTs to
  `/__dev/review-snapshot?project=<slug>` (700 ms debounce; off when remote).
- Audit log: `review_events` (append-only) — distinct from the events layer below.

## 5. Events layer (documentation events)
- An event is a thread with `meta.docKind` set: `email|push|sms|webhook|api|note`
  (`events-ui.tsx`). Colour groups: comms yellow, hooks orange, notes blue.
- Renders as cards directly under each frame (canvas) or under the stage (slides);
  never as pins, never in the Comments tab. "+ Add event" under a screen opens the
  composer (⌘/Ctrl+Enter submits).
- Resolving archives an event off the canvas. Toggle: sidebar ⋯ → Show/Hide events
  (`showDocs`). Events ride every thread path (sync, snapshot, notifications) but
  triage never acts on them.

## 6. Triage statuses
- `good | needs` per screen (legacy `broken` coerces to `needs`), rolled up to the
  flow by `worstStatus`; entries carry who/when (`model.ts`). Table
  `review_statuses`, realtime `review_statuses:<slug>`, offline key `reviews`.
- **Hidden by default:** `SHOW_REVIEW_STATUS = false` (`model.ts`) hides the pills,
  dots and borders; `SHOW_STATUS_FILTER = false` (`app.tsx`) hides the filter. The
  data and components are kept; flip the constants to bring them back.

## 7. Sidebar
- Header segment switches modality: Canvas | Single page | Flow (when lanes exist).
- The list follows the tool: pointer → **Pages** (screen feed with section
  headings; a click selects and flies the camera, or changes the slide), comment
  mode → **Comments** (every thread on the page, newest first, context line,
  unread dot; a click jumps across pages and modes).
- ⋯ menu: Hide/Show comment pins (`showComments`), Hide/Show resolved (session),
  Hide/Show events (`showDocs`). Collapses to a floating button (`sidebar`).

## 8. Board URLs
- `/review?project=<slug>` · `?page=<id>` · `?view=slides|flow` · `?screen=<id>` ·
  one-shot `?thread=<id>` (`nav.ts`). Page changes push history; the rest replace.
  A shared link wins over the stored position.
- Which board opens (`pages/Review.tsx`, `projects.ts` `resolveRequest`): `?project`
  wins; else a URL addressing a board (page/thread/view/screen) opens
  `DEFAULT_PROJECT_SLUG`; else the account's only project; else `/projects`. A slug
  that exists but isn't yours shows the request-access door; a `flows` project
  redirects to `/flows`.
- Header: brand mark (`brand.ts`), back arrow (canvas first, then the folder — only
  when there is more than one project), title, page switcher, counts. The tab
  title is `<project> · <brand> review` (`title.ts`).
- **A frame's link is the whole state** (`link.ts`, tested): its ↗ and Copy link
  name the device (`os=`), the flags (`off=` always, empty = all on; `on=` for a
  sticky or opt-in flag that is on), the default persona if the project has one,
  and the frame's seed (`#rv-seed=`). The same link looks the same in any browser,
  incognito included.
- **The address bar names the state too:** on the app's own pages the viewer
  control rewrites the URL (`addressFor`) as the device or flags change, so a
  copied address opens what that tab shows.

## 9. Download screens
- Board ⋯ menu: "Download all N screens" (ZIP, one numbered folder per flow) on the
  canvas; "Download this screen" (PNG) in Single page. Progress and cancel live in
  the header. Every shot is fresh: offscreen boot, PNG at 2×, never from the
  preview cache (`export-png.ts`, `zip.ts` — a store-only ZIP writer, no dependency).

## 10. Previews cache — three tiers
1. **IndexedDB** `rv-snapshots` (`snapshot-store.ts`): meta read whole at boot,
   blobs per frame.
2. **A public bucket** of prebuilt shots (`shot-store.ts`): reads `index.json` once,
   then `<name>.webp` with `force-cache`, and writes hits into IndexedDB. Off unless
   `VITE_SHOTS_URL` is set. Filled by `scripts/build-shots.ts` in CI
   (`workflows/review-shots.yml`) — see ci-and-triage.md.
3. **Live boot + self-capture** (`snapshot-cache.ts`, `review-capture.ts`): the board
   posts `{type:'rv-capture'}` into the frame; the app answers with a WebP at 1.5×,
   animations suspended, rAF shimmed. Boot queue of 12; exports jump the queue.
- **Invalidation** is per route: `vite-plugin-screen-versions.ts` hashes each
  `<Route>`'s transitive import closure into `/screen-versions.json`; the client
  polls it in dev (4 s) and drops entries whose route moved. No manifest → the
  cache runs OFF rather than trusting bitmaps it can't invalidate.
- Shot names are content-addressed (`shot-name.ts`: gen | version | viewport |
  src); `SHOTS_GENERATION` (env, `build-shots.ts`) is the only way to rename — and
  therefore truly re-serve — every immutable shot. Board ⋯ → **Refresh previews**
  clears the local tiers; **Capture missing previews** shoots only the gaps.
- **One transform, two callers** (`look.ts`): the board and the CI shooter turn an
  authored screen into its frame size and live URL through the same function
  (device, phone, flags), so a CI shot's name is exactly the name a frame asks for.
- **Never a blank picture:** a capture that comes back empty is discarded, not
  stored; frames paint faster by shooting the nearest missing pictures first, three
  at a time, with a lazy placeholder until each lands.
- **Versions follow only what a screen renders:** the route hash covers the
  screen's import closure, not files that merely sit beside it.

## 11. Projects, folder, registry
- `projects.ts` `PROJECTS`: `{ slug (permanent), name, blurb, kind: "board"|"flows",
  load?, archived? }`. `hrefFor(entry)` decides where opening goes. Adding a
  project = config module + registry entry + a grant.
- `/projects` (`folder.tsx`) shows only with more than one project: cards with a
  live thumbnail of the lead screen (`project-thumb.tsx`, mobile viewport, same
  cache key) and counts; flows cards draw the first diagram. Grouped: unfiled,
  then folders by position/name, Archive last (`groupByFolder`). Admins create,
  rename, delete folders and move projects (moving changes who can see it —
  `move-control.tsx` says so). Menu: theme rows, Manage access, Sign out.
- Archived = filed in the Archive folder (database); `ProjectEntry.archived` is the
  offline fallback. One committed board file per project:
  `review-board.json` for the default slug, `review-board-<slug>.json` otherwise
  (`io.ts` `snapshotFilename`, mirrored in the vite plugin).

## 12. Access
- **Edge middleware** (`middleware.ts`, Vercel): nothing is served without the
  HttpOnly `rv_auth` cookie — HMAC-SHA256 of `{email, t}` with `GATE_SECRET`,
  30 days. Serves a self-contained, unbranded email → 6-digit-code login;
  `POST /__gate/session` verifies the Supabase JWT (JWKS) and mints the cookie;
  `/__gate/logout` clears it. Fails closed (503) without its three env vars. A
  refused address gets a request-access form.
- **In-app gate** (`src/auth/`): `client.ts` one Supabase client; `LoginGate.tsx`
  the same OTP flow for local dev; `AuthProvider.tsx` `AuthGate` + `useAuthOptional`;
  asks for a display name once (prefilled by `my_default_name`). Offline (no env)
  everything renders with no gate.
- **Sign-in allowlist:** `access_rules (kind domain|email, value, is_admin,
  display_name)` enforced by the Before User Created hook + `is_email_allowed()`.
- **Per-project grants:** `project_access (project_slug, kind all|domain|email,
  value)`; RLS on threads/statuses/events via `can_access_project()`; client asks
  `my_project_slugs`, `my_is_admin` (`access.ts`, `use-access.ts`). Pure rules in
  `access-rules.ts` for tests.
- **Folders:** `project_folders`, `project_folder_items`, `folder_access` — a folder
  grant covers every project filed in it, now and later; Archive can't be granted.
- **Share panel** (`share-panel.tsx`, the Share pill): one permission level (being on
  a project means you can share it); Only people added / Everyone who can sign in;
  pending requests decided inline; directory suggestions as you type
  (`share-suggest.ts`, "Already added" tag, agents excluded). A non-admin may only
  add someone who can already sign in.
- **Request access:** signed-in → RPC `request_project_access` + the
  `request-access` function emails the owners; anonymous → from the login door
  (rate-limited, never reveals whether an address exists); approval email on decide.
- **Admin console** `/projects/access` (`admin/`): tabs Users | Projects | Folders |
  Requests, plus pages for one project, one folder, one person/domain.

## 13. Presence, chat, reactions
- Private realtime channel `review-presence:<slug>` (`presence.ts`, RLS on
  `realtime.messages`): who is on the board, which page/view/slide, cursors in
  surface-local coordinates (sent only to an audience, rate falling as it grows),
  camera only while someone follows you. Avatar row (3, then 2 + N); Edit profile
  (15 palette colours + custom hex, emoji); "Show me to others"; follow a person
  (any input of your own, or Esc, stops). Away after 10 min. No email, no
  persistence, agents never appear.
- Cursor chat: `/` or right-click → Chat, Enter sends, lasts 5 s. Reactions **1–8**;
  **E** opens the wheel (`presence-chat.tsx`). Works inside same-origin frames.

## 14. Notifications
- `review_notify_prefs` (replies opt-OUT, new threads opt-IN), `review_notifications`
  (a ledger: each thread or reply mails at most once), `review_notify_config`
  (`site_url`, `from_email`, `token`, `triage_token`). Trigger
  `notify_review_thread_changed` → pg_net → the `notify-review` function, which
  re-reads the row, diffs against the ledger, filters every recipient through
  `can_access_project`, always mails anyone @mentioned, marks items older than 72 h
  stale, and sends through Resend. UI: board ⋯ → "Email me about…".

## 15. Theme
- Auto / Light / Dark, global key `rv:theme` (`theme.ts`), resolved to `.is-dark` on
  `.rv-root`; rows shared by the board ⋯, the folder and the admin console.

## 16. Dev mode
- An inspector for developers rebuilding the screens (`src/dev/`, guide `DEV.md`
  in the app). On the board: the `</>` tool or **D**; on any product route:
  `?dev=1` or ⌘⇧D. Tabs Inspect (component stack, real props, tokens behind
  colours), Code (JSX / HTML / compiled CSS), Resources (tokens, icons, images,
  fonts — each downloadable), Export (`page.html`, `bundle.zip`). Measurement
  rulers in the page's own pixels. ↑/↓ walk the tree; Return / Shift-Return go to
  first child / parent. Three rules: never touch the ambient document, never
  `instanceof` a DOM class, namespace every class `rvdev`.
  `build.rollupOptions.output.keepNames` keeps component names in production.
- **Component catalog links** (optional, `review-options.ts` `DOCS`): a component
  tagged with `docsPage(Component, "slug")` (`review-docs.ts`) gets a "… in the
  design system ↗" link in Inspect, and the board's ⋯ menu links the catalog.
- **The Design tool** (`design.tsx`, `design-island.tsx`, `picker.ts`, `edits.ts`,
  `tray.tsx`): the toolbar's sliders button opens a floating island; pick an element
  and change Layout (flow, W/H as Fixed · Hug · Fill, gap, padding, clip),
  Appearance (opacity, radius), Fill, Stroke, Effects and Typography, previewed
  live in the frame. An element of a shared component switches between **This
  element only** and **Every instance** (warned). Each change is a source line
  (`data-at`, stamped by `vite-plugin-source-at.ts`, dev only) plus a Tailwind class
  delta. Edits are a per-browser draft until **Queue N edits** writes the batch to
  `design_edits` (or copies JSON when offline); `/don-star commit design edits`
  lands them as a commit (`references/design-commit.md`,
  `scripts/design-commit-apply.ts`). Committing needs a Tailwind-styled app.

## 17. /flows canvas
- A flow-chart document per `flows` project (`src/flows/`): nodes
  `start|step|decision|outcome|note`, labelled edges, pure ops (`model.ts`), undo/redo,
  fork, problems panel (unlabelled forks, orphans, dead ends). Stored in `flow_docs`,
  one jsonb row per diagram, autosaved 700 ms, **every save conditional on the `rev`
  it read** (a mismatch surfaces both versions). Offline → localStorage
  `flows:<slug>`, labelled "This browser only". `seed.ts` writes once, on the first
  open of an EMPTY project; afterwards the database is the document.

## 18. Keyboard and zoom
- **C** comment · **D** dev mode · **V** pointer · **Esc** backs out one layer ·
  ⌘/Ctrl + = / − zoom by 1.25 (works while typing) · ⌘/Ctrl+0 fit · slides ← → ↑ ↓ J K
  · `/` chat · 1–8 reactions · E wheel · flows ⌘Z / ⇧⌘Z.
- Canvas scale 0.14–1.6; wheel zoom anchored at the cursor; two-finger scroll pans;
  Safari `GestureEvent` pinch handled natively; touch pinch via a board-scoped
  viewport lock. Zoom belongs to the canvas, never to `index.html`.

## 19. Wiring (what install.sh does)
- `src/main.tsx`: `applySeedFromUrl()` → `installReviewTools()` FIRST, before any
  module can read storage. `review-tools.ts` installs capture, dev mode and the
  viewer control (its own React root, outside the app's router; hidden in board
  frames and on the board's own routes). Add tools there, never in main.tsx:
  main.tsx is hashed into every screen's preview version.
- `vite.config.ts`: `sourceAtPlugin()` (before `react()`),
  `reviewSnapshotPlugin('review-board.json')`, `screenVersionsPlugin()`,
  `server.watch.ignored` for the board files, `build.rollupOptions.output.keepNames`,
  the `@` alias.
- `src/review-routes.tsx` mounted inside the app's `<Routes>`; every page lazy
  (`/review`, `/projects`, `/flows`, `/projects/access/*`, `/oauth/consent`).
- `tsconfig`: `@/*` paths, `vite/client` types.
- `src/review-options.ts`: the project's flags, device paths, persona, catalog and
  MCP word lists. Project state: `--force` never overwrites it.
- `api/mcp.ts` + `api/_lib/mcp.ts` (Vercel functions), `vite.extract.config.ts`,
  npm scripts `mcp:extract`, `mcp:test`, `design:apply`.

## 20. Env vars and secrets
| Where | Variable | Effect |
| --- | --- | --- |
| client | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | unset = local board; set = shared + gated |
| client | `VITE_SHOTS_URL` | tier-2 preview bucket (build-time) |
| Vercel | `GATE_SECRET` | signs the gate cookie; rotate to sign everyone out |
| functions | `RESEND_API_KEY` | notify-review, request-access, review-triage |
| GitHub | `SHOTS_SUPABASE_URL`, `SHOTS_SERVICE_KEY` | review-shots workflow (shots AND the MCP's snapshots) |
| Vercel | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (server side too) | `api/mcp.ts` verifies OAuth tokens against the project |
| GitHub | `REVIEW_TRIAGE_TOKEN` | triage-reply workflow |
| scripts | `TRIAGE_TOKEN`, `PR_NUMBER`, `TRIAGE_URL`, `CHROMIUM_PATH` | triage-reply.mjs, review-shots.mjs |

## 21. Tests
`npm run review:test` runs every `*.test.ts` under `src/review`, `src/flows`,
`src/dev` and `src/mcp` through tsx (plain `node:assert`, no runner): access rules
and folders, mentions and read state, presence maths, screen-version hashing,
flow-graph layout, request normalisation, share suggestions, pin targets, frame
links, the ranked gate, the flows model, the Design tool's class edits and source
stamping, the MCP redaction. `npm run mcp:test` adds the MCP endpoint and the
snapshot-rows job.

## 22. Feature flags, device and per-person settings
- **Flags** (`src/review-flags.ts`; the list is the project's, `review-options.ts`
  `FLAGS`): the team switches a feature off to see the app without it. In the app,
  wrap the feature in `<Feature flag="…">` or read `useFeature("…")`; mark screens
  that exist only for it with `requires` (on the screen or its flow); list the key
  in the project's `flags` so the board's **Features** pill shows it. A screen whose
  flag is off renders as designed, dimmed and labelled.
- **The flags are the viewer's own setting**: one OFF list per browser
  (localStorage, live across tabs), the same from the board's pill and the live
  pages' corner control. A top-level link with `?off=` writes it once when opened
  fresh (a reload or back/forward never does). Board frames never read the
  setting: the board writes `off=` into each frame's src.
- **Sticky** flags (`STICKY_OFF`): once off, a link never turns them back on; only
  the viewer's switch or `?on=<flag>` does. **Opt-in** flags (`OPT_IN`): off until
  the viewer's switch or `?on=` names them, so a flag added later never switches
  itself on in old links and saved settings.
- **One flag can be set per person** (`ASSIGNABLE_FLAG`): admins set On / Off per
  address or domain, or a default for everyone, on Manage access → Users
  (`viewer_looks`, `my_look()`, `default_look()`). The sign-in gate reads it before
  its first paint; from then on links can't move it for that viewer, and their own
  switch still works until an admin changes it again.
- **Device control** (`src/review-device.ts`): Responsive · iPhone · Android, on the
  board's Features pill (a `platforms` board) and the live pages' corner control.
  A phone pick sizes frames to that phone and writes `os=ios|android` on routes in
  `APP_PATHS`; `os=responsive` is the website. The app may read it with
  `usePlatform()` to wear that phone's chrome. A frame naming no device reads the
  board's pick (`__rvLook` on the board's window), so a walk out of one page keeps
  the phone.
- **Persona** (optional, `PERSONA`): a demo persona param the app reads; links to a
  page that names none carry the default.

## 23. The hosted read-only MCP (agents read the board's screens)
- `api/mcp.ts` (Vercel function, `api/_lib/mcp.ts`): an MCP server a person's
  coding agent connects to. It signs in **as that person** through Supabase's
  OAuth 2.1 server (consent page `/oauth/consent`) and sees exactly the projects
  that person can open. Tools: `list_screens` (search titles, ids and routes),
  `get_screen` (compact JSX by default; `form` html / css / jsx-full; `node` for
  one section; paged by `max_chars` + `cursor`, 40k default), `get_outline`,
  `get_components`, `get_resources`, `get_icon_svg`, `get_screenshot`.
- Snapshots are **pre-extracted in CI**, in the same page visit as the preview
  shot (`scripts/mcp-snapshots.ts` run by `build-shots.ts`, extractor built by
  `npm run mcp:extract` from `src/dev/extract.ts`), stored in `mcp_screens` and the
  `mcp-snapshots` bucket. Review chrome stays out of snapshots.
- **Redaction and leak check** (`src/mcp/sanitize.ts`): prices blank to `$XX`
  (text, props, JSX); a snapshot citing internals (decision logs, a wiki, repo
  paths, board seeds, secrets) or any word in `MCP_NEVER_SHIP` is never uploaded
  and fails the job (red past 2% failed), so a person decides. `MCP_RENAME`
  rewrites component and class names.
- **The wall** (`supabase/mcp-screens.sql`): an OAuth token is fenced to
  `mcp_screens` and its bucket three ways (restrictive RLS on every board table, a
  PostgREST pre-request guard for the RPCs, a storage policy), and the gate never
  mints a cookie from an OAuth token.

## 24. Design-system download
- Board ⋯ → **Design file · <name>**: downloads the project's markdown design file
  (`design-systems/<name>.md` in the app, named by `design` or `designByPage` on
  the registry entry), cleaned of HTML comments and frontmatter `#` notes
  (`design-file.ts`). Hidden when the project names none.
