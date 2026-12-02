// npx tsx api/_lib/mcp.test.ts — the hosted MCP endpoint, against a fake Supabase.
//
// The fake plays RLS: it answers rows and objects only for the projects the token's person holds,
// exactly as mcp_screens' policy does, so these tests prove the endpoint passes the caller's
// token through and never widens what comes back.
import assert from 'node:assert/strict'
import { handleMcp, protectedResource, TOOLS, type Verify } from './mcp'

const ENV = { supabaseUrl: 'https://proj.supabase.co', anonKey: 'anon' }
const ORIGIN = 'https://preview.example.com'

const PEOPLE: Record<string, { email: string; projects: string[] }> = {
  'tok-dana': { email: 'dana_lee@client.example', projects: ['storefront', '__DS_PROJECT_SLUG__'] },
  'tok-other': { email: 'someone@partner.example', projects: ['__DS_PROJECT_SLUG__'] },
}
const verify: Verify = async (token) => (PEOPLE[token] ? { email: PEOPLE[token].email } : null)

const row = (project_slug: string, screen_id: string, device: string, position: number, snapshot: string) => ({
  project_slug,
  screen_id,
  device,
  page_title: 'Home',
  flow_title: 'Arrival',
  flow_section: null,
  title: `Title ${screen_id}`,
  route: `/${screen_id}`,
  viewport_w: device === 'mobile' ? 390 : 1440,
  viewport_h: 800,
  snapshot,
  position,
})
const ROWS = [
  row('storefront', 'home-01', 'desktop', 0, 'snapA'),
  row('storefront', 'home-01', 'mobile', 1, 'snapB'),
  row('storefront', 'checkout-01', 'mobile', 2, 'snapB'),
  row('miscellaneous', 'secret-01', 'mobile', 0, 'snapC'),
  row('__DS_PROJECT_SLUG__', 'billing-01', 'mobile', 0, 'snapD'),
]
ROWS[2].title = 'Pay'
ROWS[2].route = '/shop/home-01/pay'
/** Format 1, as it first shipped: still read until the re-extract lands. */
const SNAP_V1 = {
  format: 1,
  route: '/billing-01',
  device: 'mobile',
  viewport: { width: 390, height: 800 },
  jsx: '<Billing>\n  <Row\n    onClick={fn}\n    label="Plan"\n  />\n  <a href="/x" onClick={fn}>Go</a>\n</Billing>',
  html: '<div>$XX</div>',
  css: '.a{color:var(--x)}',
  tokens: [{ name: '--color-primary', value: '#000', uses: 3 }],
  icons: [],
  iconSvgs: {},
  assets: [],
  components: [{ label: '<Row> div', components: ['Row', 'Billing', 'Account', 'Shell', 'App'], props: { onClick: 'fn', label: 'Plan' }, layout: { size: '390 × 40' }, type: {}, colors: [], icon: null, text: 'Plan Go' }],
}

const fact = (label: string, components: string[], extra: Record<string, unknown> = {}) => ({
  label,
  components,
  props: {},
  layout: { size: '100 × 40', display: 'block', padding: '0', margin: '0', border: '0', radius: '0', gap: '—' },
  type: { font: 'Manrope', weight: '400', size: '14px', lineHeight: '21px', letterSpacing: '0' },
  colors: [{ property: 'color', value: 'rgb(0, 2, 41)', token: '--primary' }],
  icon: null,
  text: '',
  ...extra,
})

// Lines of the compact JSX, numbered for the marks below.
const JSX = [
  '<Home>', //                                     0
  ' <SiteNav>', //                                 1  section "site-nav" 1-4
  '  <MobileMenu open={false}>', //                2  hidden 2-3
  '  </MobileMenu>', //                            3
  ' </SiteNav>', //                                4
  ' <Hero>', //                                    5  section "hero" 5-11
  '  <h1>Lose weight</h1>', //                     6
  '  <span>$</span>', //                           7
  '  <Tooltip>secret</Tooltip>', //                8  hidden 8-9
  '  <span>49</span>', //                          9
  '  <Link to="/start" className="st-btn">Start</Link>', // 10
  ' </Hero>', //                                   11
  '</Home>', //                                    12
].join('\n')
const HTML = [
  '<div class="page">', //                  0
  '  <header class="nav">', //              1 site-nav 1-4
  '    <div class="menu hidden-menu">', //  2 hidden 2-3
  '    </div>', //                          3
  '  </header>', //                         4
  '  <section class="hero p-4">', //        5 hero 5-8
  '    <h1 class="h1">Lose weight</h1>', // 6
  '    <a class="st-btn" href="/start">Start</a>', // 7
  '  </section>', //                        8
  '</div>', //                              9
].join('\n')
const SNAP_V2 = {
  format: 2,
  route: '/home-01',
  device: 'mobile',
  viewport: { width: 390, height: 800 },
  page: { width: 390, height: 4200 },
  jsx: JSX,
  jsxFull: JSX.replace('<Hero>', '<Hero onClick={fn}>'),
  html: HTML,
  cssBlocks: [
    [['page'], '.page { display: block; }'],
    [['menu', 'hidden-menu'], '.hidden-menu { color: var(--menu); }'],
    [['hero'], '.hero { color: var(--primary); }'],
    [['st-btn'], '@media (hover: hover) {\n  .st-btn:hover { background: var(--accent); }\n}'],
  ],
  cssVars: { '--primary': 'var(--color-midnight-900)', '--color-midnight-900': '#000229', '--accent': '#2273b5', '--menu': '#fff' },
  outline: [
    { id: 'site-nav', parent: null, depth: 1, name: '<SiteNav> header', bounds: [0, 0, 390, 64] },
    { id: 'hero', parent: null, depth: 1, name: '<Hero> section', title: 'Lose weight', bounds: [0, 64, 390, 520] },
    { id: 'shelf', parent: 'hero', depth: 2, name: 'ul', bounds: [0, 300, 390, 200], items: 14 },
    { id: 'dialog', parent: null, depth: 1, name: 'dialog', title: 'One invoice', bounds: [0, 400, 390, 444], text: 'One invoice Total paid $XX' },
  ],
  marks: {
    jsx: { ranges: { 'site-nav': [1, 5], hero: [5, 12] }, hidden: [[2, 4], [8, 9]] },
    jsxFull: { ranges: { 'site-nav': [1, 5], hero: [5, 12] }, hidden: [[2, 4], [8, 9]] },
    html: { ranges: { 'site-nav': [1, 5], hero: [5, 9] }, hidden: [[2, 4]] },
  },
  tokens: [
    { name: '--color-primary', value: '#000', uses: 3 },
    { name: '--tw-gradient-from', value: 'rgba(0, 0, 0, 0)', uses: 659 },
    { name: '--clear', value: 'transparent', uses: 9 },
  ],
  icons: [{ name: 'check', source: 'lucide-react', usage: '<Check />', count: 1 }],
  iconSvgs: { check: '<svg>check</svg>' },
  assets: [
    { kind: 'image', file: 'hero.webp', size: '800×600', rendered: '390×292', bytes: 1000, via: '<img>', object: 'assets/abc.webp' },
    { kind: 'image', file: 'menu.webp', size: '80×60', rendered: '0×0', bytes: 100, via: '<img>', object: 'assets/def.webp' },
    { kind: 'image', file: 'remote.png', size: '80×60', rendered: '80×60', bytes: null, via: '<img>', object: null },
  ],
  components: [
    fact('<SiteNav> header.nav', ['SiteNav', 'Home'], { node: 'site-nav', role: 'banner', class: 'nav' }),
    fact('<MobileMenu> div.menu', ['MobileMenu', 'SiteNav', 'Home'], { node: 'site-nav', hidden: 'display:none', class: 'menu hidden-menu' }),
    fact('<Hero> section.hero', ['Hero', 'Home'], { node: 'hero', class: 'hero p-4', props: { onClick: 'fn', title: 'Lose weight', items: '{}' }, text: 'Lose weight' }),
    fact('<Link> a.st-btn', ['Link', 'Hero', 'Home'], { node: 'hero', role: 'link', class: 'st-btn', text: 'Start' }),
    fact('<Card> div', ['Card', 'Shelf', 'Hero', 'Home'], {
      node: 'shelf',
      colors: [{ property: 'background-image', value: 'rgba(0, 0, 0, 0)', token: '--tw-gradient-from' }],
    }),
  ],
}
const SNAPS: Record<string, unknown> = { snapA: SNAP_V2, snapB: SNAP_V2, snapC: SNAP_V2, snapD: SNAP_V1 }

const calls: string[] = []
const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input))
  const token = String((init?.headers as Record<string, string>)?.authorization ?? '').replace('Bearer ', '')
  calls.push(`${init?.method ?? 'GET'} ${url.pathname} as ${token}`)
  const held = PEOPLE[token]?.projects ?? []
  if (url.pathname === '/rest/v1/mcp_screens') {
    let rows = ROWS.filter((r) => held.includes(r.project_slug))
    for (const [k, v] of url.searchParams) if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k as keyof typeof r]) === v.slice(3))
    const offset = Number(url.searchParams.get('offset') ?? 0)
    return new Response(JSON.stringify(rows.slice(offset, offset + Number(url.searchParams.get('limit') ?? 1000))))
  }
  const visible = (name: string) => ROWS.some((r) => held.includes(r.project_slug) && name.startsWith(r.snapshot + '.'))
  if (url.pathname.startsWith('/storage/v1/object/authenticated/mcp-snapshots/')) {
    const name = url.pathname.split('/').pop()!
    if (!visible(name)) return new Response('not found', { status: 400 })
    if (name.endsWith('.json')) return new Response(JSON.stringify(SNAPS[name.replace(/\.json$/, '')]))
    return new Response(new Uint8Array([1, 2, 3]))
  }
  if (url.pathname === '/storage/v1/object/sign/mcp-snapshots') {
    const { paths } = JSON.parse(String(init?.body))
    return new Response(JSON.stringify(paths.map((p: string) => ({ path: p, signedURL: `/object/sign/mcp-snapshots/${p}?token=t` }))))
  }
  return new Response('unexpected', { status: 500 })
}) as typeof fetch

let id = 0
async function rpc(method: string, params: unknown = {}, token: string | null = 'tok-dana') {
  const res = await handleMcp(
    new Request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    }),
    ENV,
    { verify, fetcher: fakeFetch },
  )
  return { res, body: res.status === 200 ? await res.json() : null }
}
const call = async (name: string, args: Record<string, unknown>, token = 'tok-dana') => {
  const { body } = await rpc('tools/call', { name, arguments: args }, token)
  return body.result as { content: { type: string; text?: string; data?: string }[]; isError?: boolean }
}
const textOf = (r: { content: { text?: string }[] }) => r.content.map((c) => c.text ?? '').join('\n')

let n = 0
const test = async (name: string, fn: () => Promise<void>) => {
  await fn()
  n++
  console.log(`ok ${n} - ${name}`)
}

await test('no token: 401 pointing at the resource metadata', async () => {
  const { res } = await rpc('tools/list', {}, null)
  assert.equal(res.status, 401)
  assert.match(res.headers.get('www-authenticate')!, /resource_metadata="https:\/\/preview\.example\.com\/\.well-known\/oauth-protected-resource\/api\/mcp"/)
})

await test('a bad token: 401 invalid_token', async () => {
  const { res } = await rpc('tools/list', {}, 'forged')
  assert.equal(res.status, 401)
  assert.match(res.headers.get('www-authenticate')!, /error="invalid_token"/)
})

await test('the metadata names Supabase Auth as the authorization server', () => {
  const m = protectedResource(ORIGIN, ENV)
  assert.equal(m.resource, `${ORIGIN}/api/mcp`)
  assert.deepEqual(m.authorization_servers, ['https://proj.supabase.co/auth/v1'])
  return Promise.resolve()
})

await test('initialize negotiates the protocol and announces tools only', async () => {
  const { body } = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  assert.equal(body.result.protocolVersion, '2025-06-18')
  assert.deepEqual(Object.keys(body.result.capabilities), ['tools'])
  assert.match(body.result.instructions, /\$XX/)
  const { body: b2 } = await rpc('initialize', { protocolVersion: '1999-01-01' })
  assert.equal(b2.result.protocolVersion, '2025-11-25')
})

await test('every tool is read-only', async () => {
  const { body } = await rpc('tools/list')
  assert.deepEqual(body.result.tools.map((t: { name: string }) => t.name), TOOLS.map((t) => t.name))
  for (const t of body.result.tools) assert.equal(t.annotations.readOnlyHint, true, t.name)
})

await test('a notification is acknowledged with 202', async () => {
  const res = await handleMcp(
    new Request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-dana' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    }),
    ENV,
    { verify, fetcher: fakeFetch },
  )
  assert.equal(res.status, 202)
})

await test('list_screens: only the projects this person holds', async () => {
  const out = textOf(await call('list_screens', {}))
  assert.match(out, /storefront: 2 screens/)
  assert.match(out, /__DS_PROJECT_SLUG__: 1 screens/)
  assert.doesNotMatch(out, /miscellaneous/)
  const other = textOf(await call('list_screens', {}, 'tok-other'))
  assert.doesNotMatch(other, /storefront/)
})

await test('list_screens folds devices into one line per screen', async () => {
  const out = textOf(await call('list_screens', { project: 'storefront' }))
  assert.match(out, /- storefront\/home-01: Title home-01 \[desktop, mobile\] \/home-01/)
})

await test('list_screens: routes are searched only when asked, and listed after title matches', async () => {
  const titles = textOf(await call('list_screens', { project: 'storefront', query: 'home-01' }))
  assert.match(titles, /storefront\/home-01/)
  assert.doesNotMatch(titles, /checkout-01/)
  const withRoutes = textOf(await call('list_screens', { project: 'storefront', query: 'home-01', in: 'routes' }))
  assert.ok(withRoutes.indexOf('storefront/home-01') < withRoutes.indexOf('# Matched by route only'))
  assert.ok(withRoutes.indexOf('# Matched by route only') < withRoutes.indexOf('storefront/checkout-01'))
  assert.match(textOf(await call('list_screens', { project: 'storefront', query: 'pay/x' })), /Pass in: "routes"/)
})

await test('a screen in a project you do not hold reads as not there', async () => {
  const r = await call('get_screen', { screen: 'miscellaneous/secret-01', form: 'jsx' })
  assert.equal(r.isError, true)
  assert.match(textOf(r), /No screen "miscellaneous\/secret-01" among the screens you can open/)
  const listed = await call('list_screens', { project: 'miscellaneous' })
  assert.match(textOf(listed), /No project "miscellaneous"/)
  const outline = await call('get_outline', { screen: 'miscellaneous/secret-01' })
  assert.equal(outline.isError, true)
})

await test('every Supabase read carries the caller\'s own token', async () => {
  calls.length = 0
  await call('get_screen', { screen: 'storefront/home-01', form: 'html' })
  assert.ok(calls.length >= 2)
  for (const c of calls) assert.match(c, / as tok-dana$/)
})

await test('the header names the page height and says the screenshot is the first viewport', async () => {
  const out = textOf(await call('get_screen', { screen: 'storefront/home-01' }))
  assert.match(out.split('\n')[0], /mobile · viewport 390×800 · page 390×4200 · \/home-01 · get_screenshot shows the first viewport only/)
  const desk = textOf(await call('get_screen', { screen: 'storefront/home-01', device: 'desktop', form: 'css' }))
  assert.match(desk, /desktop · viewport 1440×800/)
})

await test('get_screen: compact JSX by default, hidden subtrees left out, prices blanked again', async () => {
  const out = textOf(await call('get_screen', { screen: 'storefront/home-01' }))
  assert.doesNotMatch(out, /MobileMenu|secret/)
  assert.match(out, /2 hidden subtrees left out; include_hidden: true brings them back/)
  // "$" and "49" were apart, with a hidden tooltip between; out, they are neighbors and get blanked.
  assert.doesNotMatch(out, /\$(?:\s|<[^>]*>)*\d/)
  assert.match(out, /<span>XX<\/span>/)
  const all = textOf(await call('get_screen', { screen: 'storefront/home-01', include_hidden: true }))
  assert.match(all, /MobileMenu/)
  assert.match(all, /secret/)
  const full = textOf(await call('get_screen', { screen: 'storefront/home-01', form: 'jsx-full' }))
  assert.match(full, /<Hero onClick=\{fn\}>/)
})

await test('get_screen: `node` answers one section, from the left margin', async () => {
  const out = textOf(await call('get_screen', { screen: 'storefront/home-01', node: 'hero' }))
  const body = out.split('\n\n')[1]
  assert.match(body, /^<Hero>/)
  assert.doesNotMatch(out, /SiteNav/)
  const html = textOf(await call('get_screen', { screen: 'storefront/home-01', node: 'hero', form: 'html' }))
  assert.match(html, /^<section class="hero p-4">/m)
  assert.doesNotMatch(html, /<header/)
  const missing = await call('get_screen', { screen: 'storefront/home-01', node: 'nope' })
  assert.equal(missing.isError, true)
  assert.match(textOf(missing), /No section "nope".*get_outline/)
})

await test('get_screen css: only the rules for what is shown, with the variables they reach', async () => {
  const out = textOf(await call('get_screen', { screen: 'storefront/home-01', form: 'css' }))
  assert.match(out, /\.page/)
  assert.match(out, /\.hero/)
  assert.doesNotMatch(out, /hidden-menu|--menu/)
  assert.match(out, /--primary: var\(--color-midnight-900\);/)
  assert.match(out, /--color-midnight-900: #000229;/)
  const hero = textOf(await call('get_screen', { screen: 'storefront/home-01', form: 'css', node: 'hero' }))
  assert.doesNotMatch(hero, /\.page/)
  assert.match(hero, /st-btn:hover/)
  const all = textOf(await call('get_screen', { screen: 'storefront/home-01', form: 'css', include_hidden: true }))
  assert.match(all, /hidden-menu/)
})

await test('a long answer comes in parts, each naming the next cursor; the cursor is stateless', async () => {
  SNAPS.snapB = { ...SNAP_V2, jsx: Array.from({ length: 4000 }, (_, i) => `<Row n={${i}} />`).join('\n'), marks: { ...SNAP_V2.marks, jsx: { ranges: {}, hidden: [] } } }
  try {
    const body = (out: string) =>
      out
        .slice(out.indexOf('\n\n') + 2)
        .replace(/^\[Continued from cursor \d+\.\]\n\n/, '')
        .replace(/\n\n\[Cut at character [^\]]*\]$/, '')
    const whole = body(textOf(await call('get_screen', { screen: 'storefront/home-01', max_chars: 80_000 })))
    const parts: string[] = []
    let cursor = 0
    for (let i = 0; i < 40; i++) {
      const out = textOf(await call('get_screen', { screen: 'storefront/home-01', max_chars: 5_000, cursor }))
      parts.push(body(out))
      const next = /call again with cursor: (\d+)/.exec(out)
      if (!next) break
      assert.ok(Number(next[1]) > cursor)
      cursor = Number(next[1])
    }
    assert.ok(parts.length > 10)
    assert.equal(parts.join(''), whole)
    // The same cursor answers the same.
    const again = textOf(await call('get_screen', { screen: 'storefront/home-01', max_chars: 5_000, cursor }))
    assert.equal(body(again), parts[parts.length - 1])
    const past = await call('get_screen', { screen: 'storefront/home-01', cursor: 999_999 })
    assert.equal(past.isError, true)
  } finally {
    SNAPS.snapB = SNAP_V2
  }
})

await test('paging cuts on a line, under the ceiling, with the next cursor in the note', async () => {
  const long = { ...SNAP_V2, jsx: Array.from({ length: 4000 }, (_, i) => `<Row n={${i}} />`).join('\n'), marks: { ...SNAP_V2.marks, jsx: { ranges: {}, hidden: [] } } }
  SNAPS.snapB = long
  try {
    const first = textOf(await call('get_screen', { screen: 'storefront/home-01' }))
    const cursor = Number(/call again with cursor: (\d+)/.exec(first)![1])
    assert.ok(cursor <= 40_000 && cursor > 30_000)
    assert.ok(first.length < 41_000)
    const second = textOf(await call('get_screen', { screen: 'storefront/home-01', cursor }))
    assert.match(second, new RegExp(`\\[Continued from cursor ${cursor}\\.\\]\\n\\n<Row`))
    const asked = textOf(await call('get_screen', { screen: 'storefront/home-01', max_chars: 500_000 }))
    assert.ok(asked.length < 81_000, 'max_chars is capped at the ceiling')
  } finally {
    SNAPS.snapB = SNAP_V2
  }
})

await test('get_outline: the section tree, small', async () => {
  const out = textOf(await call('get_outline', { screen: 'storefront/home-01' }))
  assert.match(out, /^- site-nav: <SiteNav> header @0,0 390×64$/m)
  assert.match(out, /^- hero: <Hero> section @0,64 390×520 · "Lose weight"$/m)
  assert.match(out, /^ {2}- shelf: ul @0,300 390×200 · 14 items$/m)
  assert.match(out, /page 390×4200/)
})

const componentsOf = (r: { content: { text?: string }[] }) => {
  const out = textOf(r)
  return JSON.parse(out.slice(out.indexOf('{"components"'))).components as Record<string, unknown>[]
}

await test('a format-1 snapshot still answers, without outline or node', async () => {
  const jsx = textOf(await call('get_screen', { screen: '__DS_PROJECT_SLUG__/billing-01' }))
  assert.doesNotMatch(jsx, /\{fn\}/)
  assert.match(jsx, /label="Plan"/)
  assert.match(textOf(await call('get_screen', { screen: '__DS_PROJECT_SLUG__/billing-01', form: 'jsx-full' })), /onClick=\{fn\}/)
  assert.match(textOf(await call('get_screen', { screen: '__DS_PROJECT_SLUG__/billing-01', form: 'css' })), /\.a\{color/)
  const outline = await call('get_outline', { screen: '__DS_PROJECT_SLUG__/billing-01' })
  assert.equal(outline.isError, true)
  assert.match(textOf(outline), /captured before outlines existed/)
  assert.equal((await call('get_screen', { screen: '__DS_PROJECT_SLUG__/billing-01', node: 'hero' })).isError, true)
  const comps = componentsOf(await call('get_components', { screen: '__DS_PROJECT_SLUG__/billing-01' }))
  assert.deepEqual(comps[0].components, ['Row', 'Billing', 'Account'])
  assert.equal('onClick' in (comps[0].props as object), false)
})

await test('get_components: visible ones by default, compacted', async () => {
  const r = await call('get_components', { screen: 'storefront/home-01' })
  assert.match(textOf(r), /4 component instances; 1 hidden left out/)
  const list = componentsOf(r)
  assert.deepEqual(list.map((c) => c.label), ['<SiteNav> header.nav', '<Hero> section.hero', '<Link> a.st-btn', '<Card> div'])
  const hero = list[1]
  assert.deepEqual(hero.props, { title: 'Lose weight' })
  assert.deepEqual(hero.layout, { size: '100 × 40', display: 'block' })
  assert.equal('letterSpacing' in (hero.type as object), false)
  assert.equal('class' in hero, false)
  assert.deepEqual(list[3].components, ['Card', 'Shelf', 'Hero'])
  // A transparent value is never put down to a token.
  assert.equal((list[3].colors as { token: string | null }[])[0].token, null)
  assert.equal(componentsOf(await call('get_components', { screen: 'storefront/home-01', include_hidden: true })).length, 5)
})

await test('get_components: `name` matches role, class and text; `node` takes a section and what is inside it', async () => {
  const buttons = componentsOf(await call('get_components', { screen: 'storefront/home-01', name: 'Button' }))
  assert.deepEqual(buttons.map((c) => c.label), ['<Link> a.st-btn'])
  assert.deepEqual(componentsOf(await call('get_components', { screen: 'storefront/home-01', name: 'banner' })).map((c) => c.label), ['<SiteNav> header.nav'])
  assert.deepEqual(componentsOf(await call('get_components', { screen: 'storefront/home-01', name: 'start' })).map((c) => c.label), ['<Link> a.st-btn'])
  const hero = componentsOf(await call('get_components', { screen: 'storefront/home-01', node: 'hero' }))
  assert.deepEqual(hero.map((c) => c.label), ['<Hero> section.hero', '<Link> a.st-btn', '<Card> div'])
  assert.equal((await call('get_components', { screen: 'storefront/home-01', node: 'nope' })).isError, true)
})

await test('get_resources: no links unless asked; only files the screen shows; no Tailwind internals or transparent tokens', async () => {
  calls.length = 0
  const plain = textOf(await call('get_resources', { screen: 'storefront/home-01' }))
  assert.equal(calls.some((c) => c.includes('/object/sign/')), false)
  const res = JSON.parse(plain.slice(plain.indexOf('{"tokens"')))
  assert.deepEqual(res.files.map((f: { file: string }) => f.file), ['hero.webp'])
  assert.equal('url' in res.files[0], false)
  assert.equal('object' in res.files[0], false)
  assert.deepEqual(res.tokens.map((t: { name: string }) => t.name), ['--color-primary'])
  assert.match(res.note, /include_urls: true/)
  const linked = textOf(await call('get_resources', { screen: 'storefront/home-01', include_urls: true }))
  const withUrls = JSON.parse(linked.slice(linked.indexOf('{"tokens"')))
  assert.match(withUrls.files[0].url, /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/sign\/mcp-snapshots\/assets\/abc\.webp/)
  assert.equal('object' in withUrls.files[0], false)
})

await test('get_icon_svg and get_screenshot answer; the screenshot says it is the first viewport', async () => {
  assert.equal(textOf(await call('get_icon_svg', { screen: 'storefront/home-01', name: 'check' })), '<svg>check</svg>')
  const shot = await call('get_screenshot', { screen: 'storefront/home-01' })
  assert.match(shot.content[0].text!, /page 390×4200 .* first viewport only/)
  assert.equal(shot.content[1].type, 'image')
  assert.equal(shot.content[1].data, btoa(String.fromCharCode(1, 2, 3)))
})

await test('GET is refused; batching is refused', async () => {
  const get = await handleMcp(new Request(`${ORIGIN}/api/mcp`), ENV, { verify, fetcher: fakeFetch })
  assert.equal(get.status, 405)
  const batch = await handleMcp(
    new Request(`${ORIGIN}/api/mcp`, { method: 'POST', headers: { authorization: 'Bearer tok-dana' }, body: '[{"jsonrpc":"2.0","id":1,"method":"ping"}]' }),
    ENV,
    { verify, fetcher: fakeFetch },
  )
  assert.equal((await batch.json()).error.code, -32600)
})

console.log(`\n${n} passed`)
