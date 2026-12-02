/*
  Source stamping — every JSX element carries WHERE it was written.

  The design panel (dev/design.tsx) turns a tweak made on the canvas into a class change in
  this repo. For that an element on screen has to name its source, and nothing at runtime
  does: React 19 dropped `_debugSource`, and dev mode deliberately reads no files. So this
  pre-transform adds one attribute per JSX element before the React plugin ever sees the
  file:

    <button className="…">        →  <button data-at="pages/Intake.tsx:120:8" className="…">
    <Button color="accent">       →  <Button data-at-use="pages/Intake.tsx:118:6" color="accent">

  Two attributes, on purpose. A host element's `data-at` is ITS OWN line — the place a change
  to it lands. A component's `data-at-use` is the CALL SITE, and reaches the DOM only when the
  component spreads its props (most of src/design-system does), so the host's own `data-at`
  always survives and the panel can tell "edit this one instance" (the call site) from "edit
  the component for everyone" (the element's own line inside the component's file).

  Paths are relative to src/ and carry line:column of the `<`, so two elements on one line stay
  distinct. The attribute is inserted FIRST, so an explicit prop or a later spread wins.
  Fragments take no props and are skipped; so is board tooling (dev/, review/, flows/, auth/),
  which is never the thing under edit.

  It runs in the build too: dev mode ships to the deployed preview, and that is where the
  design team actually works. ponytail: ~30 bytes per element in the bundle; make it dev-only
  (`apply: 'serve'`) if the deployed panel is ever retired.

  The TypeScript parser is the one already here for `tsc -b`; a regex over JSX would misread
  generics, comparisons and strings. Columns shift within a line and lines never move, so
  the map is a cheap hires one from magic-string.
*/

import MagicString from 'magic-string'
import ts from 'typescript'
import type { Plugin } from 'vite'

export const AT_ATTR = 'data-at'
export const USE_ATTR = 'data-at-use'

const SKIP = /^(?:dev|review|flows|auth)\//

/** The stamped source, or null when the file has no JSX to stamp. Exported for the test. */
export function stampSource(code: string, rel: string): { code: string; map: ReturnType<MagicString['generateMap']> } | null {
  if (!code.includes('<')) return null
  const sf = ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const ms = new MagicString(code)
  let stamped = 0
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(sf)
      const fragment = name === 'Fragment' || name.endsWith('.Fragment')
      if (!fragment) {
        const host = ts.isIdentifier(node.tagName) && /^[a-z]/.test(name)
        const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        // `attributes.pos` is the first position after the tag name (and any type arguments).
        ms.appendLeft(node.attributes.pos, ` ${host ? AT_ATTR : USE_ATTR}="${rel}:${line + 1}:${character + 1}"`)
        stamped++
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (!stamped) return null
  return { code: ms.toString(), map: ms.generateMap({ hires: true, source: rel }) }
}

export function sourceAtPlugin(): Plugin {
  let srcRoot = ''
  return {
    name: 'att-source-at',
    enforce: 'pre',
    configResolved(config) {
      srcRoot = `${config.root.replace(/\\/g, '/')}/src/`
    },
    transform(code, id) {
      const file = id.split('?')[0]!
      if (!file.endsWith('.tsx') || !file.startsWith(srcRoot) || file.includes('/node_modules/')) return null
      const rel = file.slice(srcRoot.length)
      if (SKIP.test(rel)) return null
      return stampSource(code, rel)
    },
  }
}
