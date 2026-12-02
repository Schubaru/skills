// npx tsx src/dev/source-at.test.ts — the stamp lands on hosts and components, never on
// fragments, and leaves every line where it was.
import assert from 'node:assert/strict'
import { stampSource } from './vite-plugin-source-at'

const src = [
  `import { Button } from './x'`,
  `export function A() {`,
  `  return (<>`,
  `    <div className="p-4"><Button color="accent">Go</Button><img src="a" /></div>`,
  `    <Foo.Bar<T> x={1} />`,
  `  </>)`,
  `}`,
].join('\n')

const out = stampSource(src, 'pages/A.tsx')
assert.ok(out)
const lines = out.code.split('\n')
assert.equal(lines.length, 7, 'line count unchanged')
assert.ok(lines[3]!.includes(`<div data-at="pages/A.tsx:4:5" className="p-4">`), lines[3])
assert.ok(lines[3]!.includes(`<Button data-at-use="pages/A.tsx:4:26" color="accent">`), lines[3])
assert.ok(lines[3]!.includes(`<img data-at="pages/A.tsx:4:60" src="a" />`), lines[3])
assert.ok(lines[4]!.includes(`<Foo.Bar<T> data-at-use="pages/A.tsx:5:5" x={1} />`), lines[4])
assert.ok(!out.code.includes('<> data-at'), 'fragment untouched')
assert.equal(stampSource('const a = 1 < 2', 'x.tsx'), null, 'no JSX, no stamp')
console.log('source-at ok')
