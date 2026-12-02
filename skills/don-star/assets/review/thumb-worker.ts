// The board's thumbnail cutter, off the main thread: decoding a 2160px shot and
// encoding its thumb blocked the canvas while a cold page filled in.
import { shrink } from "./thumb-cut";

type In = { id: number; blob: Blob; w: number };
const scope = self as unknown as { onmessage: (e: MessageEvent<In>) => void; postMessage: (m: unknown) => void };

scope.onmessage = async (e) => {
  const { id, blob, w } = e.data;
  scope.postMessage({ id, blob: await shrink(blob, w) });
};
