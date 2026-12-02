/*
  The hosted MCP: board screens, read-only, as the person whose agent asks.

  POST /api/mcp speaks MCP's Streamable HTTP transport, stateless: every request is one JSON-RPC
  message answered with one JSON body (no sessions, no SSE stream, no batching). Hand-rolled
  rather than the SDK: seven read-only tools need ~one switch statement, and the Edge runtime
  keeps the bundle small.

  AUTH IS SUPABASE'S OAuth 2.1 SERVER. An agent with no token gets a 401 whose WWW-Authenticate
  points at /.well-known/oauth-protected-resource (served by middleware.ts from `protectedResource()`
  below); that names Supabase Auth as the authorization server; the client registers itself,
  sends the person to /oauth/consent (src/pages/OAuthConsent.tsx) and comes back with an access
  token for THAT person. This file only verifies the token's signature and issuer.

  WHO SEES WHAT IS NOT DECIDED HERE. Every read goes to Supabase WITH THE PERSON'S TOKEN, so RLS
  decides: `mcp_screens` rows follow can_access_project() (the board's own rule), and snapshot
  objects follow the rows (supabase/mcp-screens.sql). A screen the person can't open answers
  exactly like one that doesn't exist. And an OAuth token reaches nothing else in the project:
  the same file fences it off every other table, RPC and bucket.

  WHAT IT SERVES is what the review-shots job (scripts/build-shots.ts + scripts/mcp-snapshots.ts) wrote: board frames, prices blanked,
  passed through the leak check (src/mcp/sanitize.ts). It never opens the app.
*/

import { createRemoteJWKSet, jwtVerify } from 'jose'
import { blankPriceText } from '../../src/mcp/sanitize'

export type McpEnv = { supabaseUrl: string; anonKey: string }

export type Caller = { token: string; email: string }

/** Verifies a bearer token. Injectable so the tests need no signing key. */
export type Verify = (token: string, env: McpEnv) => Promise<{ email: string } | null>

const SERVER_INFO = { name: '__DS_PROJECT_SLUG__-screens', title: '__DS_PROJECT_NAME__ design screens', version: '1.0.0' }
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const BUCKET = 'mcp-snapshots'
const PAGE = 1000
const SIGNED_URL_SECONDS = 3600
/** The most one answer carries; `max_chars` can ask for up to this. Claude
 *  Code refuses an MCP answer over 25k tokens. */
const MAX_TEXT = 80_000
/** What a paged answer carries by default: under 20k tokens even for CSS and
 *  JSON, the densest text these tools return (~3 characters a token). */
const DEFAULT_CHARS = 40_000
const MIN_CHARS = 2_000

const INSTRUCTIONS = [
  'Read-only access to the __DS_PROJECT_NAME__ design screens you can open on the review board.',
  'Start with list_screens (no arguments lists your projects; pass a project to list its screens).',
  'Screen ids look like "project/screen-id". Most screens exist at two devices, mobile and desktop; mobile frames wear the iPhone skin, which sets some headings in title case.',
  'For a screen, read get_outline first: its section ids go in `node` on get_screen and get_components. A sheet or modal open on the screen is listed there as a dialog with all its text.',
  'get_screen returns the rendered JSX (compact by default), HTML, or compiled CSS; get_components the component facts;',
  'get_resources the design tokens, icons and image/font files; get_screenshot a picture of the first viewport.',
  'A long answer comes in parts; each cut part names the cursor for the next.',
  'list_screens searches frame titles, so an audit finding id such as G01 finds its frames. (sample) or (placeholder) in a title means that content is invented for the demo.',
  'Prices are deliberately blanked: every figure reads $XX. Treat them as placeholders, never as values.',
].join(' ')

// --- auth ---------------------------------------------------------------------------------------

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null

export const verifySupabaseToken: Verify = async (token, env) => {
  if (!jwks) jwks = createRemoteJWKSet(new URL(`${env.supabaseUrl}/auth/v1/.well-known/jwks.json`))
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer: `${env.supabaseUrl}/auth/v1`, algorithms: ['ES256'] })
    if (payload.role !== 'authenticated' || typeof payload.email !== 'string' || !payload.email) return null
    return { email: payload.email }
  } catch {
    return null
  }
}

/** RFC 9728 metadata for this resource. Served by middleware.ts, which runs before the gate. */
export function protectedResource(origin: string, env: McpEnv) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [`${env.supabaseUrl}/auth/v1`],
    bearer_methods_supported: ['header'],
    scopes_supported: ['email'],
    resource_name: '__DS_PROJECT_NAME__ design screens',
  }
}

export const RESOURCE_METADATA_PATHS = ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']
/** Older MCP clients look for the authorization server's metadata on the MCP host itself. */
export const AUTH_SERVER_METADATA_PATHS = ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/api/mcp']

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'www-authenticate',
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS, ...extra },
  })
}

// --- Supabase, as the caller ----------------------------------------------------------------------

type Row = {
  project_slug: string
  screen_id: string
  device: 'desktop' | 'mobile'
  page_title: string
  flow_title: string
  flow_section: string | null
  title: string
  route: string
  viewport_w: number
  viewport_h: number
  snapshot: string
}

class Data {
  constructor(
    private env: McpEnv,
    private caller: Caller,
    private fetcher: typeof fetch,
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return { apikey: this.env.anonKey, authorization: `Bearer ${this.caller.token}`, ...extra }
  }

  /** Every matching row, in board order. Paged: the API returns at most 1,000 rows per call and
   *  the boards together hold more. */
  async rows(filter: string): Promise<Row[]> {
    const select = 'project_slug,screen_id,device,page_title,flow_title,flow_section,title,route,viewport_w,viewport_h,snapshot'
    const out: Row[] = []
    for (let offset = 0; ; offset += PAGE) {
      const res = await this.fetcher(
        `${this.env.supabaseUrl}/rest/v1/mcp_screens?select=${select}${filter}&order=project_slug,position&limit=${PAGE}&offset=${offset}`,
        { headers: this.headers() },
      )
      if (!res.ok) throw new Error(`Could not read screens (${res.status}).`)
      const page = (await res.json()) as Row[]
      out.push(...page)
      if (page.length < PAGE) return out
    }
  }

  async object(name: string): Promise<Response> {
    const res = await this.fetcher(`${this.env.supabaseUrl}/storage/v1/object/authenticated/${BUCKET}/${name}`, {
      headers: this.headers(),
    })
    if (!res.ok) throw new Error('That screen has no snapshot yet. It is built after each change to the screens; try again later.')
    return res
  }

  async sign(paths: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    if (!paths.length) return out
    const res = await this.fetcher(`${this.env.supabaseUrl}/storage/v1/object/sign/${BUCKET}`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS, paths }),
    })
    if (!res.ok) return out
    for (const s of (await res.json()) as { path?: string; signedURL?: string | null }[]) {
      if (s.path && s.signedURL) out.set(s.path, `${this.env.supabaseUrl}/storage/v1${s.signedURL}`)
    }
    return out
  }
}

// --- tools --------------------------------------------------------------------------------------

const SCREEN = { type: 'string', description: 'Screen id from list_screens, "project/screen-id".' }
const DEVICE = {
  type: 'string',
  enum: ['mobile', 'desktop'],
  description: 'Which device the screen was captured at. Defaults to mobile when it exists.',
}
const NODE = { type: 'string', description: 'A section id from get_outline: answer for that section only.' }
const INCLUDE_HIDDEN = {
  type: 'boolean',
  description: "Also include what paints nothing (display:none, visibility:hidden, 0×0: a closed menu, the other breakpoint's nav). Default false.",
}
const MAX_CHARS = {
  type: 'integer',
  description: `Most characters to return in one answer (default ${DEFAULT_CHARS / 1000}k, at most ${MAX_TEXT / 1000}k). A longer answer ends with the cursor for the next part.`,
}
const CURSOR = { type: 'integer', description: 'Where to continue, from the end of a cut answer. Default 0.' }
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

export const TOOLS = [
  {
    name: 'list_screens',
    title: 'List screens',
    description:
      'Your projects, or one project\'s screens grouped by page and flow. With no arguments: the projects you can open. With `project`: every screen in it. `query` filters by title, page and flow; with `in: "routes"` it matches routes too, those listed last.',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Project slug from the no-argument listing.' },
        query: { type: 'string', description: 'Case-insensitive text to match.' },
        in: { type: 'string', enum: ['routes'], description: 'Also match `query` against routes.' },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_outline',
    title: 'Get outline',
    description:
      "A screen's visible sections as a tree: each one's id, component, position and size on the page, and heading. Small: read it first, then pass a section's id as `node` to get_screen or get_components.",
    inputSchema: { type: 'object', properties: { screen: SCREEN, device: DEVICE }, required: ['screen'] },
    annotations: READ_ONLY,
  },
  {
    name: 'get_screen',
    title: 'Get screen code',
    description:
      "One screen's markup, its visible parts unless `include_hidden`. 'jsx' (default) = the React tree as it rendered, compact: real props, no handlers, a Link printed once, icons by name, long data props as {…}. 'jsx-full' = the same tree with every prop. 'html' = the rendered DOM. 'css' = what its Tailwind classes compile to, with the design-token custom properties they use.",
    inputSchema: {
      type: 'object',
      properties: {
        screen: SCREEN,
        device: DEVICE,
        form: { type: 'string', enum: ['jsx', 'jsx-full', 'html', 'css'] },
        node: NODE,
        include_hidden: INCLUDE_HIDDEN,
        max_chars: MAX_CHARS,
        cursor: CURSOR,
      },
      required: ['screen'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_components',
    title: 'Get components',
    description:
      'The component instances on a screen, in page order: component stack (itself and two owners), rendered props, box (size, padding, radius, gap), type, colors with the design token behind each, and its own text. `name` matches component names, role, classes and text ("Button" finds a.st-btn).',
    inputSchema: {
      type: 'object',
      properties: {
        screen: SCREEN,
        device: DEVICE,
        name: { type: 'string', description: 'Text to match, e.g. "Button".' },
        node: NODE,
        include_hidden: INCLUDE_HIDDEN,
        max_chars: MAX_CHARS,
        cursor: CURSOR,
      },
      required: ['screen'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_resources',
    title: 'Get resources',
    description:
      'What a screen is built from: design tokens (name, value, uses), icons (as the design system names them), and the image/font/video files it shows. `include_urls: true` adds download links valid for one hour.',
    inputSchema: {
      type: 'object',
      properties: {
        screen: SCREEN,
        device: DEVICE,
        include_urls: { type: 'boolean', description: 'Add a one-hour download link to each file. Default false.' },
        max_chars: MAX_CHARS,
        cursor: CURSOR,
      },
      required: ['screen'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_icon_svg',
    title: 'Get icon SVG',
    description: 'The rendered SVG of one icon on a screen, by the name get_resources gives.',
    inputSchema: {
      type: 'object',
      properties: { screen: SCREEN, device: DEVICE, name: { type: 'string' } },
      required: ['screen', 'name'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_screenshot',
    title: 'Get screenshot',
    description: 'A picture of the screen as captured (prices blanked): the first viewport only, not the whole page.',
    inputSchema: { type: 'object', properties: { screen: SCREEN, device: DEVICE }, required: ['screen'] },
    annotations: READ_ONLY,
  },
]

type ToolResult = { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean }

const text = (value: unknown): ToolResult => {
  let s = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (s.length > MAX_TEXT) s = `${s.slice(0, MAX_TEXT)}\n\n[Cut at ${MAX_TEXT.toLocaleString('en-US')} characters.]`
  return { content: [{ type: 'text', text: s }] }
}

class ToolError extends Error {}

const enc = (v: string) => encodeURIComponent(v)
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const int = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : undefined
const yes = (v: unknown) => v === true || v === 'true'

/** One part of a long answer. The cursor is a character offset into the whole
 *  body, so it is stateless: the same call with the same cursor answers the
 *  same. A cut lands on a line break when one is near. The header repeats on
 *  every part. */
function paged(head: string, body: string, args: Record<string, unknown>): ToolResult {
  const max = Math.min(MAX_TEXT, Math.max(MIN_CHARS, int(args.max_chars) ?? DEFAULT_CHARS))
  const start = Math.min(int(args.cursor) ?? 0, body.length)
  if (start > 0 && start >= body.length) {
    throw new ToolError(`cursor ${start} is past the end (${body.length.toLocaleString('en-US')} characters). Start again from 0.`)
  }
  let end = Math.min(body.length, start + max)
  if (end < body.length) {
    const nl = body.lastIndexOf('\n', end - 1)
    if (nl > start + max / 2) end = nl + 1
  }
  const parts = [head]
  if (start > 0) parts.push(`[Continued from cursor ${start}.]`)
  parts.push(body.slice(start, end))
  if (end < body.length) {
    parts.push(
      `[Cut at character ${end.toLocaleString('en-US')} of ${body.length.toLocaleString('en-US')}. For the next part, call again with cursor: ${end}. For less at once, read get_outline and pass a node.]`,
    )
  }
  return { content: [{ type: 'text', text: parts.join('\n\n') }] }
}

async function resolveScreen(data: Data, args: Record<string, unknown>): Promise<Row> {
  const id = str(args.screen)
  const slash = id?.indexOf('/') ?? -1
  if (!id || slash < 1) throw new ToolError('Pass `screen` as "project/screen-id", from list_screens.')
  const rows = await data.rows(`&project_slug=eq.${enc(id.slice(0, slash))}&screen_id=eq.${enc(id.slice(slash + 1))}`)
  // Unknown and not-yours read the same: RLS already removed what this person can't open.
  if (!rows.length) throw new ToolError(`No screen "${id}" among the screens you can open. Call list_screens.`)
  const want = str(args.device)
  const row = want ? rows.find((r) => r.device === want) : (rows.find((r) => r.device === 'mobile') ?? rows[0])
  if (!row) throw new ToolError(`"${id}" has no ${want} capture. It has: ${rows.map((r) => r.device).join(', ')}.`)
  return row
}

// --- snapshots ----------------------------------------------------------------------------------

type Marks = { ranges: Record<string, [number, number]>; hidden: [number, number][] }
type OutlineNode = { id: string; parent: string | null; depth: number; name: string; title?: string; bounds: [number, number, number, number]; items?: number; text?: string }
type ComponentFact = {
  label: string
  components: string[]
  node?: string
  hidden?: string
  role?: string
  class?: string
  props: Record<string, string>
  layout: Record<string, string>
  type: Record<string, string>
  colors: { property: string; value: string; token: string | null }[]
  icon: { usage: string; source: string; name: string } | null
  text: string
}
type Token = { name: string; value: string; uses: number }
type Asset = { kind: string; file: string; size: string; rendered: string; bytes: number | null; via: string; object: string | null }

type SnapshotBase = {
  route: string
  device: string
  viewport: { width: number; height: number }
  tokens: Token[]
  icons: { name: string }[]
  iconSvgs: Record<string, string>
  assets: Asset[]
  components: ComponentFact[]
}
/** Format 1: one string per form, nothing marked. Still read
 *  until every snapshot has been re-extracted in format 2. */
type SnapshotV1 = SnapshotBase & { format: 1; jsx: string; html: string; css: string }
/** Format 2: compact and full JSX, the outline and the hidden
 *  subtrees located by line, CSS as blocks a slice can be filtered to. */
type SnapshotV2 = SnapshotBase & {
  format: 2
  page: { width: number; height: number }
  jsx: string
  jsxFull: string
  html: string
  cssBlocks: [string[], string][]
  cssVars: Record<string, string>
  outline: OutlineNode[]
  marks: { jsx: Marks; jsxFull: Marks; html: Marks }
}
type Snapshot = SnapshotV1 | SnapshotV2

async function snapshotOf(data: Data, row: Row): Promise<Snapshot> {
  const snap = (await (await data.object(`${row.snapshot}.json`)).json()) as Snapshot
  if (snap.format !== 1 && snap.format !== 2) throw new ToolError('This snapshot was written in a newer format. Try again after the next deploy.')
  return snap
}

/** What every answer about a screen starts with. */
function header(row: Row, snap?: Snapshot | null): string {
  const page = snap?.format === 2 ? ` · page ${snap.page.width}×${snap.page.height}` : ''
  return `${row.title} · ${row.project_slug}/${row.screen_id} · ${row.device} · viewport ${row.viewport_w}×${row.viewport_h}${page} · ${row.route} · get_screenshot shows the first viewport only`
}

const OLD_FORMAT =
  'This screen was captured before outlines existed. Its snapshot is rebuilt after the next change to the screens; until then, read it whole, in parts, with max_chars and cursor.'

function outlineNode(snap: Snapshot, node: string): SnapshotV2 {
  if (snap.format !== 2) throw new ToolError(OLD_FORMAT)
  if (!snap.outline.some((n) => n.id === node)) throw new ToolError(`No section "${node}" on this screen. get_outline lists them.`)
  return snap
}

/** The section and every section inside it. */
function subtreeIds(snap: SnapshotV2, node: string): Set<string> {
  const out = new Set([node])
  for (const n of snap.outline) if (n.parent && out.has(n.parent)) out.add(n.id)
  return out
}

/** A text's lines, cut to one section and with the hidden subtrees taken out. */
function linesOf(text: string, marks: Marks, node: string | undefined, includeHidden: boolean): { lines: string[]; dropped: number } {
  const all = text.split('\n')
  let [from, to] = [0, all.length]
  if (node) {
    const r = marks.ranges[node]
    if (!r) throw new ToolError(`Section "${node}" has no lines in this form (it is not React-rendered). Try form: "html".`)
    ;[from, to] = r
  }
  const skip = new Set<number>()
  let dropped = 0
  if (!includeHidden) {
    for (const [a, b] of marks.hidden) {
      if (a < from || b > to) continue
      dropped++
      for (let i = a; i < b; i++) skip.add(i)
    }
  }
  const lines: string[] = []
  for (let i = from; i < to; i++) if (!skip.has(i)) lines.push(all[i])
  // A section reads from the left margin.
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length))
  return { lines: Number.isFinite(indent) && indent > 0 ? lines.map((l) => l.slice(indent)) : lines, dropped }
}

const hiddenNote = (n: number) => (n ? `\n// ${n} hidden subtree${n === 1 ? '' : 's'} left out; include_hidden: true brings them back.` : '')

/** Classes named in HTML text. */
function classesInHtml(html: string): Set<string> {
  const out = new Set<string>()
  for (const m of html.matchAll(/\sclass="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) out.add(c.replace(/&quot;/g, '"'))
  return out
}

/** The CSS for a set of classes: the blocks that style them, then the custom
 *  properties those blocks reference, resolved transitively. */
function cssFor(snap: SnapshotV2, classes: Set<string>): string {
  const blocks = snap.cssBlocks.filter(([cls]) => cls.some((c) => classes.has(c))).map(([, css]) => css)
  const vars = new Map<string, string>()
  const queue = blocks.flatMap((b) => [...b.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))
  while (queue.length) {
    const name = queue.shift()!
    const value = snap.cssVars[name]
    if (vars.has(name) || value === undefined) continue
    vars.set(name, value)
    for (const m of value.matchAll(/var\((--[\w-]+)/g)) queue.push(m[1])
  }
  const root = vars.size
    ? `:root {\n${[...vars]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `  ${k}: ${v};`)
        .join('\n')}\n}`
    : ''
  return [root, ...blocks].filter(Boolean).join('\n\n')
}

/** Format 1's JSX made lighter: handlers out. The rest of the compact form
 *  needs format 2's extractor. */
const lighterV1Jsx = (jsx: string) =>
  jsx
    .split('\n')
    .filter((l) => !/^\s*\w+=\{fn\}\s*$/.test(l))
    .map((l) => l.replace(/\s\w+=\{fn\}/g, ''))
    .join('\n')

function screenText(snap: Snapshot, form: string, node: string | undefined, includeHidden: boolean): string {
  if (snap.format === 1) {
    if (node) throw new ToolError(OLD_FORMAT)
    return form === 'jsx' ? lighterV1Jsx(snap.jsx) : form === 'jsx-full' ? snap.jsx : form === 'html' ? snap.html : snap.css
  }
  if (node) outlineNode(snap, node)
  if (form === 'css') {
    // The classes on what is shown (the section, or the visible page) pick the rules.
    const { lines } = linesOf(snap.html, snap.marks.html, node, includeHidden)
    return cssFor(snap, classesInHtml(lines.join('\n'))) || '/* No rules for this part of the screen. */'
  }
  const key = form === 'jsx' ? 'jsx' : form === 'jsx-full' ? 'jsxFull' : 'html'
  const { lines, dropped } = linesOf(snap[key], snap.marks[key], node, includeHidden)
  return lines.join('\n') + hiddenNote(dropped)
}

// --- components, compacted ------------------------------------------------------------------------

/** "Button" should find a.st-btn: the short forms class names use. */
const ALIASES: Record<string, string[]> = { button: ['btn'], image: ['img'], navigation: ['nav'], background: ['bg'], description: ['desc'] }

function matchesName(c: ComponentFact, want: string): boolean {
  const words = [want, ...(ALIASES[want] ?? [])]
  const hay = [...c.components, c.label, c.role ?? '', c.class ?? '', c.text].map((s) => s.toLowerCase())
  return words.some((w) => hay.some((h) => h.includes(w)))
}

const isTransparent = (v: string) => /^transparent$|^rgba\([^)]*,\s*0(?:\.0+)?\)$|\/\s*0(?:\.0+)?%?\s*\)$/i.test(v.trim())
const ZERO = new Set(['0', '—', 'normal', 'none'])

/** A component fact without what says nothing: handlers, empty objects, zero
 *  sides, owners past two; a long data prop as {…}; no token for a color
 *  nobody sees. Works on both formats. */
function compactFact(c: ComponentFact): Record<string, unknown> {
  const props: Record<string, string> = {}
  for (const [k, v] of Object.entries(c.props)) {
    if (v === 'fn' || v === '{}' || v === '[]') continue
    props[k] = /^[[{]/.test(v) && v.length > 200 ? '{…}' : v
  }
  const layout: Record<string, string> = {}
  for (const [k, v] of Object.entries(c.layout)) if (k === 'size' || !ZERO.has(v)) layout[k] = v
  const type: Record<string, string> = {}
  for (const [k, v] of Object.entries(c.type)) if (!(k === 'letterSpacing' && v === '0')) type[k] = v
  const colors = c.colors.map((x) => (x.token && (x.token.startsWith('--tw-') || isTransparent(x.value)) ? { ...x, token: null } : x))
  return {
    label: c.label,
    components: c.components.slice(0, 3),
    ...(c.node ? { node: c.node } : {}),
    ...(c.hidden ? { hidden: c.hidden } : {}),
    ...(c.role ? { role: c.role } : {}),
    ...(Object.keys(props).length ? { props } : {}),
    layout,
    type,
    colors,
    ...(c.icon ? { icon: c.icon } : {}),
    ...(c.text ? { text: c.text } : {}),
  }
}

/** JSON with one item per line: valid when whole, readable when cut. */
function jsonLines(fields: [string, unknown][]): string {
  const parts = fields.map(([k, v]) =>
    Array.isArray(v) ? `${JSON.stringify(k)}:[\n${v.map((x) => JSON.stringify(x)).join(',\n')}\n]` : `${JSON.stringify(k)}:${JSON.stringify(v)}`,
  )
  return `{${parts.join(',\n')}}`
}

// --- the tools ------------------------------------------------------------------------------------

async function listScreens(data: Data, args: Record<string, unknown>): Promise<ToolResult> {
  const project = str(args.project)
  const query = str(args.query)?.toLowerCase()
  const inRoutes = str(args.in) === 'routes'
  const rows = await data.rows(project ? `&project_slug=eq.${enc(project)}` : '')
  if (!rows.length) {
    return text(project ? `No project "${project}" among the projects you can open. Call list_screens with no arguments.` : 'You have no screens yet. Ask for access to a project on the review board.')
  }

  if (!project && !query) {
    const byProject = new Map<string, { screens: Set<string>; pages: Set<string> }>()
    for (const r of rows) {
      const p = byProject.get(r.project_slug) ?? { screens: new Set(), pages: new Set() }
      p.screens.add(r.screen_id)
      p.pages.add(r.page_title)
      byProject.set(r.project_slug, p)
    }
    const lines = [...byProject].map(([slug, p]) => `- ${slug}: ${p.screens.size} screens on ${p.pages.size} pages (${[...p.pages].join(', ')})`)
    return text(`Your projects:\n${lines.join('\n')}\n\nCall list_screens with a project to see its screens.`)
  }

  // Title, page and flow matches first; a route alone is weaker evidence, and
  // only searched when asked for (every route under /web matches "site").
  const named = (r: Row) => !query || [r.title, r.flow_title, r.page_title, r.flow_section ?? '', r.screen_id].some((s) => s.toLowerCase().includes(query))
  const first = rows.filter(named)
  const firstIds = new Set(first.map((r) => `${r.project_slug}/${r.screen_id}`))
  const byRoute =
    query && inRoutes ? rows.filter((r) => !firstIds.has(`${r.project_slug}/${r.screen_id}`) && r.route.toLowerCase().includes(query)) : []
  if (!first.length && !byRoute.length) {
    return text(`Nothing matches "${args.query}" in titles, pages or flows.${inRoutes ? ' Nor in routes.' : ' Pass in: "routes" to search routes too.'}`)
  }
  const out = grouped(first)
  if (byRoute.length) out.push(`${out.length ? '\n' : ''}# Matched by route only`, ...grouped(byRoute))
  return text(out.join('\n'))
}

/** One line per screen, its devices folded in; grouped page → flow, in board order as written. */
function grouped(shown: Row[]): string[] {
  const groups = new Map<string, Map<string, Map<string, { row: Row; devices: string[] }>>>()
  for (const r of shown) {
    const page = groups.get(r.page_title) ?? new Map()
    const flowKey = r.flow_section ? `${r.flow_section} · ${r.flow_title}` : r.flow_title
    const flow = page.get(flowKey) ?? new Map()
    const key = `${r.project_slug}/${r.screen_id}`
    const hit = flow.get(key)
    if (hit) hit.devices.push(r.device)
    else flow.set(key, { row: r, devices: [r.device] })
    page.set(flowKey, flow)
    groups.set(r.page_title, page)
  }
  const out: string[] = []
  for (const [page, flows] of groups) {
    out.push(`## ${page}`)
    for (const [flow, screens] of flows) {
      out.push(`### ${flow}`)
      for (const [id, { row, devices }] of screens) out.push(`- ${id}: ${row.title} [${devices.sort().join(', ')}] ${row.route}`)
    }
  }
  return out
}

function outlineText(row: Row, snap: SnapshotV2): string {
  const lines = snap.outline.map((n) => {
    const [x, y, w, h] = n.bounds
    const items = n.items ? ` · ${n.items} items` : ''
    const title = n.title ? ` · "${n.title}"` : ''
    const said = n.text ? `\n  Says: ${n.text}` : ''
    return `${'  '.repeat(Math.max(0, n.depth - 1))}- ${n.id}: ${n.name} @${x},${y} ${w}×${h}${items}${title}${said}`
  })
  return [
    header(row, snap),
    '',
    'Sections (id: component and tag @x,y on the page width×height · heading). Pass an id as `node` to get_screen or get_components.',
    ...lines,
  ].join('\n')
}

async function runTool(data: Data, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  switch (name) {
    case 'list_screens':
      return listScreens(data, args)

    case 'get_outline': {
      const row = await resolveScreen(data, args)
      const snap = await snapshotOf(data, row)
      if (snap.format !== 2) throw new ToolError(OLD_FORMAT)
      return text(blankPriceText(outlineText(row, snap)))
    }

    case 'get_screen': {
      const form = str(args.form) ?? 'jsx'
      if (!['jsx', 'jsx-full', 'html', 'css'].includes(form)) throw new ToolError('`form` is one of jsx, jsx-full, html, css.')
      const row = await resolveScreen(data, args)
      const snap = await snapshotOf(data, row)
      const node = str(args.node)
      // Blanked again on the way out: taking hidden lines out can bring a "$"
      // and a figure that were apart onto neighboring lines.
      const body = blankPriceText(screenText(snap, form, node, yes(args.include_hidden)))
      return paged(`// ${header(row, snap)}${node ? ` · section ${node}` : ''}`, body, args)
    }

    case 'get_components': {
      const row = await resolveScreen(data, args)
      const snap = await snapshotOf(data, row)
      const want = str(args.name)?.toLowerCase()
      const node = str(args.node)
      const inside = node ? subtreeIds(outlineNode(snap, node), node) : null
      const includeHidden = yes(args.include_hidden)
      const asked = snap.components.filter((c) => (!inside || (!!c.node && inside.has(c.node))) && (!want || matchesName(c, want)))
      const shown = includeHidden ? asked : asked.filter((c) => !c.hidden)
      const left = asked.length - shown.length
      const note = `${shown.length} component instance${shown.length === 1 ? '' : 's'}${left ? `; ${left} hidden left out (include_hidden: true brings them back)` : ''}.`
      return paged(`${header(row, snap)}${node ? ` · section ${node}` : ''}\n${note}`, jsonLines([['components', shown.map(compactFact)]]), args)
    }

    case 'get_resources': {
      const row = await resolveScreen(data, args)
      const snap = await snapshotOf(data, row)
      // A file the screen does not show, or with no stored copy to hand out, is left out.
      const files = snap.assets.filter((a) => a.object && a.rendered !== '0×0')
      const withUrls = yes(args.include_urls)
      const signed = withUrls ? await data.sign([...new Set(files.map((a) => a.object!))]) : new Map<string, string>()
      const tokens = snap.tokens.filter((t) => !t.name.startsWith('--tw-') && !isTransparent(t.value))
      const body = jsonLines([
        ['tokens', tokens],
        ['icons', snap.icons],
        ['files', files.map(({ object, ...a }) => (withUrls ? { ...a, url: signed.get(object!) ?? null } : a))],
        ['note', withUrls ? `File links expire after ${SIGNED_URL_SECONDS / 60} minutes; call again for fresh ones.` : 'Pass include_urls: true for download links valid for one hour.'],
      ])
      return paged(header(row, snap), body, args)
    }

    case 'get_icon_svg': {
      const row = await resolveScreen(data, args)
      const snap = await snapshotOf(data, row)
      const svg = snap.iconSvgs[str(args.name) ?? '']
      if (!svg) throw new ToolError(`No icon named "${args.name}" on ${row.project_slug}/${row.screen_id}. Its icons: ${snap.icons.map((i) => i.name).join(', ') || 'none'}.`)
      return text(svg)
    }

    case 'get_screenshot': {
      const row = await resolveScreen(data, args)
      // The snapshot is read only for the page height; the picture stands without it.
      const [image, snap] = await Promise.all([data.object(`${row.snapshot}.webp`), snapshotOf(data, row).catch(() => null)])
      const bytes = new Uint8Array(await image.arrayBuffer())
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return {
        content: [
          { type: 'text', text: header(row, snap) },
          { type: 'image', data: btoa(bin), mimeType: 'image/webp' },
        ],
      }
    }

    default:
      throw new ToolError(`Unknown tool "${name}".`)
  }
}

// --- the endpoint ---------------------------------------------------------------------------------

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

const rpcError = (id: RpcMessage['id'], code: number, message: string) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const rpcResult = (id: RpcMessage['id'], result: unknown) => json({ jsonrpc: '2.0', id, result })

export async function handleMcp(
  request: Request,
  env: McpEnv,
  deps: { verify?: Verify; fetcher?: typeof fetch } = {},
): Promise<Response> {
  const verify = deps.verify ?? verifySupabaseToken
  const fetcher = deps.fetcher ?? fetch
  const origin = new URL(request.url).origin

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  // Stateless: no server-initiated stream to open.
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405, { allow: 'POST, OPTIONS' })

  const challenge = (error?: string) =>
    json({ error: error ?? 'unauthorized' }, 401, {
      'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"${error ? `, error="${error}"` : ''}`,
    })
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]?.trim()
  if (!token) return challenge()
  const who = await verify(token, env)
  if (!who) return challenge('invalid_token')
  const data = new Data(env, { token, email: who.email }, fetcher)

  let msg: RpcMessage
  try {
    msg = (await request.json()) as RpcMessage
  } catch {
    return rpcError(null, -32700, 'Parse error')
  }
  if (Array.isArray(msg) || !msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(null, -32600, 'Invalid request: one JSON-RPC 2.0 message per POST.')
  }
  // A notification (no id) is acknowledged and nothing more.
  if (msg.id === undefined) return new Response(null, { status: 202, headers: CORS })

  switch (msg.method) {
    case 'initialize': {
      const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : ''
      return rpcResult(msg.id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return rpcResult(msg.id, {})
    case 'tools/list':
      return rpcResult(msg.id, { tools: TOOLS })
    case 'tools/call': {
      const name = String(msg.params?.name ?? '')
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>
      try {
        return rpcResult(msg.id, await runTool(data, name, args))
      } catch (err) {
        // Reported as tool content: the agent can act on "no such screen"; a protocol error reads as a broken server.
        const message = err instanceof ToolError ? err.message : `Something went wrong reading that screen. (${(err as Error).message})`
        return rpcResult(msg.id, { content: [{ type: 'text', text: message }], isError: true })
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`)
  }
}
