// npx tsx src/review/ranked-gate.test.ts
import assert from "node:assert/strict";
import { rankedGate } from "./ranked-gate";

const tick = () => new Promise((r) => setTimeout(r, 0));

async function order(limit: number, ranks: number[]): Promise<number[]> {
  const gate = rankedGate(limit);
  const started: number[] = [];
  const holds = ranks.map((r, i) => {
    const slot = gate.acquire(() => r);
    void slot.granted.then(() => started.push(i));
    return slot;
  });
  await tick();
  for (let n = 0; n < ranks.length; n++) {
    const running = started[n];
    holds[running].release();
    await tick();
  }
  return started;
}

// 1. One slot: everyone who asks together is ranked together, nearest first —
//    the first to ask gets no head start.
assert.deepEqual(await order(1, [5, 9, 1, 3]), [2, 3, 0, 1]);

// 2. Equal ranks keep arrival order.
assert.deepEqual(await order(1, [0, 2, 2, 2]), [0, 1, 2, 3]);

// 3. Ranks are read when a slot frees, not when asked: a waiter that moved
//    closer meanwhile goes first.
{
  const gate = rankedGate(1);
  const got: string[] = [];
  const a = gate.acquire(() => 0);
  let farNow = 10;
  const b = gate.acquire(() => farNow);
  const c = gate.acquire(() => 5);
  void b.granted.then(() => got.push("b"));
  void c.granted.then(() => got.push("c"));
  farNow = 1;
  a.release();
  await tick();
  assert.deepEqual(got, ["b"]);
  b.release();
  c.release();
}

// 4. A withdrawn waiter never runs and frees nothing.
{
  const gate = rankedGate(1);
  const a = gate.acquire(() => 0);
  const b = gate.acquire(() => 1);
  let ran = false;
  void b.granted.then(() => (ran = true));
  b.release();
  a.release();
  await tick();
  assert.equal(ran, false);
  const c = gate.acquire();
  let cRan = false;
  void c.granted.then(() => (cRan = true));
  await tick();
  assert.equal(cRan, true);
}

// 5. The cap holds, and a rank that throws reads as last.
{
  const gate = rankedGate(2);
  let live = 0;
  let peak = 0;
  const jobs = [3, 1, 2, 0].map((r, i) =>
    gate.run(
      async () => {
        live++;
        peak = Math.max(peak, live);
        await tick();
        live--;
        return i;
      },
      i === 3 ? () => { throw new Error("gone"); } : () => r,
    ),
  );
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3]);
  assert.equal(peak, 2);
}

console.log("ranked-gate: all passed");
