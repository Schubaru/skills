// Bounded concurrency that serves the NEAREST waiter first.
//
// The board's background work (shot downloads, thumbnail cuts, app boots that
// photograph a screen) all queue behind small caps. First-come order filled the
// canvas in mount order, which is page order: zoomed into the middle of a page,
// the screens in front of you waited behind every screen above them. Each waiter
// carries a rank instead, read at the moment a slot frees, so a pan or zoom
// re-orders the queue without anyone re-queueing.

/** Lower runs sooner. Read lazily, every time a slot frees. */
export type Rank = () => number;

export type GateSlot = { granted: Promise<void>; release: () => void };

export type RankedGate = {
  /** One release() covers every path: while queued it withdraws the request;
   *  once granted it frees the slot. Safe to call twice. */
  acquire: (rank?: Rank) => GateSlot;
  run: <T>(task: () => Promise<T>, rank?: Rank) => Promise<T>;
};

const LAST: Rank = () => Infinity;

function read(rank: Rank): number {
  try {
    const r = rank();
    return Number.isNaN(r) ? Infinity : r;
  } catch {
    return Infinity;
  }
}

export function rankedGate(limit: number): RankedGate {
  let active = 0;
  // Insertion order breaks ties, so equal ranks stay first come, first served.
  const waiting: { grant: () => void; rank: Rank }[] = [];

  const next = () => {
    while (active < limit && waiting.length) {
      let best = 0;
      let bestRank = read(waiting[0].rank);
      for (let i = 1; i < waiting.length; i++) {
        const r = read(waiting[i].rank);
        if (r < bestRank) {
          best = i;
          bestRank = r;
        }
      }
      waiting.splice(best, 1)[0].grant();
    }
  };

  const acquire = (rank: Rank = LAST): GateSlot => {
    let state: "waiting" | "granted" | "done" = "waiting";
    let grant!: () => void;
    const granted = new Promise<void>((res) => {
      grant = () => {
        if (state !== "waiting") return;
        state = "granted";
        active++;
        res();
      };
    });
    const entry = { grant, rank };
    waiting.push(entry);
    // Granted a microtask later, never inline: a board page mounts its frames
    // in one commit, so every frame that asks in that commit is ranked against
    // the others. Inline, the first few to ask (page order) took the free
    // slots before the nearest one had asked at all.
    queueMicrotask(next);
    const release = () => {
      if (state === "granted") {
        state = "done";
        active--;
        next();
      } else if (state === "waiting") {
        state = "done";
        const i = waiting.indexOf(entry);
        if (i >= 0) waiting.splice(i, 1);
      }
    };
    return { granted, release };
  };

  const run = async <T>(task: () => Promise<T>, rank?: Rank): Promise<T> => {
    const slot = acquire(rank);
    await slot.granted;
    try {
      return await task();
    } finally {
      slot.release();
    }
  };

  return { acquire, run };
}

/** How far an element sits from the middle of the window, in screen px:
 *  the rank of a frame on the canvas. Detached or hidden reads as last.
 *  Every freed slot re-ranks every waiter, and a fresh read while pictures are
 *  landing forces a layout of the whole board (360ms of a cold 98-frame page).
 *  So a known element answers from its last read and is re-measured on the next
 *  animation frame, in one batch, when the browser lays out anyway. A pan still
 *  re-orders the queue a frame later. */
export function distanceFromCenter(el: Element | null | undefined): number {
  if (!el?.isConnected) return Infinity;
  const hit = ranks.get(el);
  const age = hit ? performance.now() - hit.at : Infinity;
  if (age > RANK_STALE_MS) return measure(el); // first read, or rAF isn't running (hidden tab)
  if (age > RANK_FRESH_MS) {
    remeasure.add(el);
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        for (const e of remeasure) if (e.isConnected) measure(e);
        remeasure.clear();
      });
    }
  }
  return hit!.d;
}

function measure(el: Element): number {
  const r = el.getBoundingClientRect();
  const d = !r.width && !r.height ? Infinity : Math.hypot(r.left + r.width / 2 - window.innerWidth / 2, r.top + r.height / 2 - window.innerHeight / 2);
  ranks.set(el, { at: performance.now(), d });
  return d;
}

const RANK_FRESH_MS = 100;
const RANK_STALE_MS = 2000;
const ranks = new WeakMap<Element, { at: number; d: number }>();
const remeasure = new Set<Element>();
let scheduled = false;
