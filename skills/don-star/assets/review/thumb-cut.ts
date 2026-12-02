// Shrinks a full-size board shot to a thumbnail (snapshot-cache.ts). Runs in
// thumb-worker.ts, off the board's thread; the same code is the fallback where
// a worker can't start.
export async function shrink(src: Blob, w: number): Promise<Blob | null> {
  try {
    if (typeof OffscreenCanvas === "undefined") return null;
    // Width alone keeps the aspect ratio: one decode, not a probe decode first.
    const bmp = await createImageBitmap(src, { resizeWidth: w, resizeQuality: "high" });
    const canvas = new OffscreenCanvas(w, bmp.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return await canvas.convertToBlob({ type: "image/webp", quality: 0.82 });
  } catch {
    return null;
  }
}
