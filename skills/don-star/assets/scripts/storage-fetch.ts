/*
  fetch() for Supabase Storage, with retries.

  The four review-shots shards upload shots AND MCP snapshots at once, and
  Storage answers a burst with `429 too_many_connections`. A thrown fetch, a
  429 or a 5xx is a busy server, not an answer: wait (backing off, with jitter
  so the shards don't retry in step) and ask again. Any other status is
  returned as is.
*/

const TRIES = 7;

export async function storageFetch(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(url, init);
      if (res.status !== 429 && res.status < 500) return res;
    } catch (err) {
      if (attempt >= TRIES) throw err;
    }
    if (attempt >= TRIES) return res!;
    await res?.body?.cancel().catch(() => {});
    // 0.5s, 1s, 2s, 4s, 8s, 16s, each plus up to half again.
    const wait = 500 * 2 ** (attempt - 1);
    await new Promise((r) => setTimeout(r, wait + Math.random() * wait * 0.5));
  }
}
