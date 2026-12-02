/*
  Runnable check for pins that follow their element across devices
  (src/review/pin-target.ts). Run:  npx tsx src/review/pin-target.test.ts
  No test framework — plain assert, exits non-zero on failure. The DOM halves
  (targetAt, findTarget) are checked in the browser; these are the rules.

    §1  FRAME UNITS ↔ PAGE PX round-trip, under the frame's title bar.
    §2  A PIN SITS ON ITS OWN WIDTH, on a width it was found on, and nowhere
        else: not looked up yet, or not on that layout, it is parked.
    §3  WHAT IS OWED: a pin without a target owes one, whatever width is on
        screen; a pin with a target owes a look-up on another width until one
        is kept for this screen version. A walked-off pin (`seen`) or one of
        unknown width owes nothing (the hook gives an unrecorded pin Web's).
*/
import assert from 'node:assert'
import { foundAt, frameToPage, needsLookup, pageToFrame, parkedAt, spotFor } from './pin-target'
import type { CommentAnchor, PinTarget } from './model'

// §1
for (const k of [960 / 1440, 1, 393 / 390]) {
  const p = frameToPage(300, 500, k)
  const back = pageToFrame(p.x, p.y, k)
  assert.ok(Math.abs(back.dx - 300) <= 1 && Math.abs(back.dy - 500) <= 1, `round trip at k=${k}`)
}
assert.equal(frameToPage(10, 0, 1).y, 0, 'the title bar is page top')

// §2
const target: PinTarget = { tag: 'button', text: 'Continue', nth: 0, fx: 0.5, fy: 0.5 }
const web: CommentAnchor = { type: 'screen', screenId: 's', dx: 700, dy: 400, fw: 960, target }
assert.deepEqual(spotFor(web, 960), { dx: 700, dy: 400 })
assert.equal(spotFor(web, 393), null)
assert.ok(parkedAt(web, 393) && !parkedAt(web, 960))
const found: CommentAnchor = { ...web, at: { '393': { dx: 190, dy: 610, v: 'a' } } }
assert.deepEqual(spotFor(found, 393), { dx: 190, dy: 610 })
assert.ok(!parkedAt(found, 393) && foundAt(found, 393) && !foundAt(found, 960))
const missing: CommentAnchor = { ...web, at: { '393': { dx: 0, dy: 0, v: 'a', miss: true } } }
assert.ok(parkedAt(missing, 393), 'not on that layout: parked')
const seen: CommentAnchor = { ...found, seen: { url: '/x', x: 1, y: 1, vw: 1440 } }
assert.ok(spotFor(seen, 960) === null && spotFor(seen, 393) === null, 'a walked-off pin never sits on the frame')
assert.ok(!parkedAt(seen, 393) && !foundAt(seen, 393), 'its own parking (where.ts), not this one')

// §3
const bare: CommentAnchor = { type: 'screen', screenId: 's', dx: 100, dy: 100, fw: 393 }
assert.equal(needsLookup(bare, 393, 'a'), 'target')
assert.equal(needsLookup(bare, 960, 'a'), 'target', 'looked up where it was made, from either view')
assert.equal(needsLookup(web, 960, 'a'), null)
assert.equal(needsLookup(web, 393, 'a'), 'spot')
assert.equal(needsLookup(found, 393, 'a'), null)
assert.equal(needsLookup(found, 393, 'b'), 'spot', 'the screen changed: look again')
assert.equal(needsLookup(seen, 393, 'a'), null)
assert.equal(needsLookup({ type: 'screen', screenId: 's', dx: 1, dy: 1 }, 393, 'a'), null, 'unknown width')

console.log('pin-target: all assertions passed')
