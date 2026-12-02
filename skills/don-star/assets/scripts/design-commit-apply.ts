/*
  design-commit-apply — rewrite the source for a batch of design-panel edits.

  The deterministic half of `/don-star commit design edits` (the don-star skill's references/don-star commit design edits.md). The board's
  Design tool records each edit as the JSX element it lands on (`at`: "pages/Intake.tsx:120:8",
  the `<`'s line:column, stamped by src/dev/vite-plugin-source-at.ts) and a class delta
  (`remove`, `add`). This finds that element with the TypeScript parser and rewrites its
  `className`:

    className="a b"                      → the literal, rewritten
    className={'a b'} / {`a b`}          → same
    className={cn('a b', cond && 'c')}   → `remove` taken out of every string argument,
                                           `add` appended to the first
    no className                         → one is added
    anything else (a variable, a prop)   → reported as MANUAL, untouched, for the skill to judge
    an instance OVERRIDE (`inner` set)   → MANUAL: the change is to an element inside a design-
                                           system component, for this one call site only; no
                                           className at `at` reaches it, so the skill decides how

  Usage:  npx tsx scripts/don-star commit design edits-apply.ts <batch.json> [--dry]
  Prints one line per edit — applied / manual (why) / missing (why) — and exits 1 when
  nothing could be applied. Never writes on --dry.
*/

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { applyClasses } from '../src/dev/edits'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src')

type Edit = { id: string; at: string; inner?: string | null; prop: string; label: string; from: string; to: string; remove: string[]; add: string[]; scope: string; element: string; component?: string | null }
type Batch = { id: string; edits: Edit[] }

const [, , file, flag] = process.argv
if (!file) {
  console.error('usage: npx tsx scripts/don-star commit design edits-apply.ts <batch.json> [--dry]')
  process.exit(2)
}
const dry = flag === '--dry'
const batch = JSON.parse(readFileSync(file, 'utf8')) as Batch | Batch[]
const edits = (Array.isArray(batch) ? batch : [batch]).flatMap((b) => b.edits)

/** Edits grouped by file, applied last-position-first so earlier offsets stay true. */
const byFile = new Map<string, Edit[]>()
for (const e of edits) byFile.set(e.at.split(':')[0]!, [...(byFile.get(e.at.split(':')[0]!) ?? []), e])

let applied = 0
const lines: string[] = []

for (const [rel, list] of byFile) {
  const path = join(SRC, rel)
  let code: string
  try {
    code = readFileSync(path, 'utf8')
  } catch {
    for (const e of list) lines.push(`missing  ${e.at}  (${e.label}) — file not found`)
    continue
  }
  const sf = ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  type Change = { start: number; end: number; text: string; edit: Edit }
  const changes: Change[] = []

  for (const e of list) {
    if (e.inner) {
      lines.push(`manual   ${e.at}  (${e.label}: ${e.from} → ${e.to})  override inside this <${e.component}> — the element is ${e.inner}; remove [${e.remove.join(' ')}] add [${e.add.join(' ')}] for this instance only`)
      continue
    }
    const [, l, c] = e.at.split(':')
    const lineCount = sf.getLineStarts().length
    const pos = Number(l) >= 1 && Number(l) <= lineCount ? sf.getPositionOfLineAndCharacter(Number(l) - 1, Number(c) - 1) : -1
    const el = pos >= 0 ? elementAt(sf, pos) : null
    if (!el) {
      lines.push(`missing  ${e.at}  (${e.label}) — no JSX element at that position; the file moved since the edit`)
      continue
    }
    const attr = el.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(sf) === 'className')
    if (!attr) {
      changes.push({ start: el.tagName.end + (el.typeArguments?.end ? el.typeArguments.end - el.tagName.end : 0), end: el.tagName.end, text: ` className="${e.add.join(' ')}"`, edit: e })
      continue
    }
    const init = attr.initializer
    const literal = (n: ts.Node | undefined): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | null =>
      n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n : null
    const expr = init && ts.isJsxExpression(init) ? init.expression : null
    const lit = literal(init) ?? literal(expr)
    if (lit) {
      const quote = code[lit.getStart(sf)]!
      changes.push({ start: lit.getStart(sf), end: lit.end, text: `${quote}${applyClasses(lit.text, e.remove, e.add)}${quote}`, edit: e })
      continue
    }
    if (expr && ts.isCallExpression(expr)) {
      const strings = expr.arguments.map(literal).filter((x): x is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => !!x)
      if (strings.length) {
        strings.forEach((s, i) => {
          const quote = code[s.getStart(sf)]!
          const next = applyClasses(s.text, e.remove, i === 0 ? e.add : [])
          if (next !== s.text) changes.push({ start: s.getStart(sf), end: s.end, text: `${quote}${next}${quote}`, edit: e })
        })
        continue
      }
    }
    lines.push(`manual   ${e.at}  (${e.label}: ${e.from} → ${e.to})  className is ${expr ? expr.getText(sf).slice(0, 60) : '?'}; remove [${e.remove.join(' ')}] add [${e.add.join(' ')}]`)
  }

  changes.sort((a, b) => b.start - a.start)
  let out = code
  for (const ch of changes) out = out.slice(0, ch.start) + ch.text + out.slice(ch.end)
  const done = new Set(changes.map((c) => c.edit.id))
  for (const e of list) if (done.has(e.id)) lines.push(`applied  ${e.at}  (${e.label}: ${e.from} → ${e.to})  -[${e.remove.join(' ')}] +[${e.add.join(' ')}]`)
  applied += done.size
  if (!dry && out !== code) writeFileSync(path, out)
}

for (const l of lines) console.log(l)
console.log(`${applied}/${edits.length} applied${dry ? ' (dry run, nothing written)' : ''}`)
process.exit(applied ? 0 : 1)

/** The JSX element whose `<` sits at `pos`. */
function elementAt(sf: ts.SourceFile, pos: number): ts.JsxOpeningElement | ts.JsxSelfClosingElement | null {
  let hit: ts.JsxOpeningElement | ts.JsxSelfClosingElement | null = null
  const visit = (n: ts.Node) => {
    if (hit) return
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.getStart(sf) === pos) {
      hit = n
      return
    }
    if (n.getStart(sf) <= pos && n.end >= pos) ts.forEachChild(n, visit)
  }
  visit(sf)
  return hit
}
