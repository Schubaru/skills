/*
  Runnable check for where a comment was really made (src/review/where.ts).
  Run:  npx tsx src/review/where.test.ts
  No test framework — plain assert, exits non-zero on failure.

    §1  A ROUTE IS ITS PATH AND REAL PARAMS. Param order and cosmetic params
        (`fn`) never make two urls different pages.
    §2  A FRAME IS OFF ITS SCREEN when its route no longer fits the screen's src,
        or when the reviewer has touched it and the heading has changed since.
        An untouched frame is never off on its heading alone.
    §3  A PIN IS DRAWN ONLY WHERE IT WAS MADE. One without `seen` belongs to the
        screen at rest; one with `seen` shows only on that route AND heading.
*/
import assert from 'node:assert'
import { routeKey, urlFitsSrc } from './nav'
import { isOffScreen, madeAtOtherSize, madeInView, pinIsHere, samePlace, seenLabel } from './where'
import type { CommentAnchor } from './model'

// §1
assert.equal(routeKey('/intake?b=2&a=1'), routeKey('/intake?a=1&b=2'))
assert.equal(routeKey('/firstrun/mid?s=arrival&fn=Aldo'), routeKey('/firstrun/mid?s=arrival&fn=Sam'))
assert.notEqual(routeKey('/firstrun/mid?s=arrival'), routeKey('/firstrun/mid?s=intent'))
assert.equal(routeKey('/intake#rv-seed=x'), '/intake')
assert.ok(urlFitsSrc('/intake?needs=weight&email=a', '/intake?needs=weight'))
assert.ok(!urlFitsSrc('/intake', '/intake?needs=weight'))
assert.ok(!urlFitsSrc('/register?needs=weight', '/intake?needs=weight'))

// §2
const src = '/intake?needs=weight'
assert.equal(isOffScreen({ url: '/intake?needs=weight', heading: 'Q1' }, src, undefined), false, 'untouched')
assert.equal(isOffScreen({ url: '/intake?needs=weight', heading: 'Q2' }, src, undefined), false, 'untouched, heading alone')
assert.equal(isOffScreen({ url: '/intake?needs=weight', heading: 'Q1' }, src, 'Q1'), false, 'touched, same page')
assert.equal(isOffScreen({ url: '/intake?needs=weight', heading: 'Q2' }, src, 'Q1'), true, 'touched, next question')
assert.equal(isOffScreen({ url: '/account', heading: 'Q1' }, src, undefined), true, 'walked off the route')
assert.equal(isOffScreen({ url: '/intake?needs=weight' }, src, null), false, 'no heading either side')

// §3
const plain: CommentAnchor = { type: 'screen', screenId: 's', dx: 1, dy: 1 }
const seen: CommentAnchor = {
  type: 'screen', screenId: 's', dx: 1, dy: 1,
  seen: { url: '/intake?needs=weight', heading: 'Q2', x: 1, y: 1, vw: 390 },
}
const q2 = { url: '/intake?needs=weight&fn=A', heading: 'Q2' }
assert.ok(pinIsHere(plain, q2, false))
assert.ok(!pinIsHere(plain, q2, true))
assert.ok(pinIsHere(seen, q2, true))
assert.ok(!pinIsHere(seen, { url: '/intake?needs=weight', heading: 'Q3' }, true))
assert.ok(!pinIsHere(seen, null, false))
assert.ok(pinIsHere({ type: 'world', x: 0, y: 0, pageId: 'p' }, null, true))
assert.ok(samePlace(q2, { url: '/intake?fn=B&needs=weight', heading: 'Q2' }))
assert.equal(seenLabel({ url: '/account?x=1', x: 0, y: 0, vw: 1 }), '/account')

// §4 a pin made at another frame size (the board's device control)
const web: CommentAnchor = { type: 'screen', screenId: 's', dx: 759, dy: 350, fw: 1440 }
const phone: CommentAnchor = { type: 'screen', screenId: 's', dx: 120, dy: 300, fw: 393 }
assert.ok(madeAtOtherSize(web, 393), 'a Web pin on an iPhone frame')
assert.ok(!madeAtOtherSize(web, 1440), 'a Web pin on a Web frame')
assert.ok(madeAtOtherSize(phone, 1440), 'a phone pin on a Web frame')
assert.ok(!madeAtOtherSize(phone, 393.4), 'same size within a pixel')
assert.ok(madeAtOtherSize({ type: 'screen', screenId: 's', dx: 759, dy: 350 }, 393), 'unrecorded, past the right edge')
assert.ok(!madeAtOtherSize({ type: 'screen', screenId: 's', dx: 200, dy: 350 }, 393), 'unrecorded, inside the frame')
assert.ok(!madeAtOtherSize({ ...seen, fw: 1440 }, 393), 'a seen pin is placed from page pixels')
assert.equal(madeInView(web), 'desktop')
assert.equal(madeInView(phone), 'mobile')
assert.equal(madeInView({ type: 'screen', screenId: 's', dx: 759, dy: 0 }), 'desktop')

console.log('where.test.ts: all checks pass')
