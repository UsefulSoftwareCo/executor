export const codecs = ["av01.0.13M.08", "avc1.42E033", "avc1.42E028", "vp8"];

export async function viewerCodecs() {
  if (typeof VideoDecoder === "undefined") return [];
  const supported = await Promise.all(
    codecs.map(async (codec) => {
      try {
        return (await VideoDecoder.isConfigSupported({ codec, optimizeForLatency: true }))
          .supported;
      } catch {
        return false;
      }
    }),
  );
  return codecs.filter((_, i) => supported[i]);
}

export function pagePixels(canvas: HTMLCanvasElement, shown: () => void, failed: () => void) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Missing viewer surface");
  canvas.width = 0;
  let active = true;
  let revision = 0;
  let refined = 0;
  let pressure = false;
  let decoder: VideoDecoder | undefined;
  const pages = new Map<number, readonly [width: number, height: number]>();

  const put = (image: VideoFrame | ImageBitmap, width: number, height: number) => {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.drawImage(image, 0, 0);
    // external: 4:2:0 video loses the last row or column of an odd-sized page.
    const [w, h] =
      "displayWidth" in image ? [image.displayWidth, image.displayHeight] : [width, height];
    if (w < width) context.drawImage(canvas, w - 1, 0, 1, h, w, 0, 1, h);
    if (h < height) context.drawImage(canvas, 0, h - 1, width, 1, 0, h, width, 1);
    shown();
  };
  const decode = (codec: string) => {
    if (decoder && decoder.state !== "closed") decoder.close();
    pages.clear();
    const mine = new VideoDecoder({
      error: failed,
      output(frame) {
        try {
          const page = pages.get(frame.timestamp);
          pages.delete(frame.timestamp);
          if (active && mine === decoder && page && frame.timestamp > refined) put(frame, ...page);
        } finally {
          frame.close();
        }
      },
    });
    mine.configure({ codec, optimizeForLatency: true });
    decoder = mine;
  };
  return {
    codec: decode,
    overloaded() {
      const value = pressure;
      pressure = false;
      return value;
    },
    video(key: boolean, bytes: Uint8Array<ArrayBuffer>) {
      if (!decoder) return;
      if (decoder.decodeQueueSize >= 3) pressure = true;
      if (decoder.decodeQueueSize > 8) throw new Error("Video decoder stalled");
      const head = new DataView(bytes.buffer, bytes.byteOffset, 4);
      revision = Math.max(revision + 1, Math.round(performance.now() * 1000));
      pages.set(revision, [head.getUint16(0), head.getUint16(2)]);
      decoder.decode(
        new EncodedVideoChunk({
          type: key ? "key" : "delta",
          timestamp: revision,
          data: bytes.subarray(4),
        }),
      );
    },
    still(png: Uint8Array<ArrayBuffer>) {
      const at = revision;
      void createImageBitmap(new Blob([png], { type: "image/png" }))
        .then((image) => {
          try {
            if (!active || at !== revision) return;
            refined = at;
            put(image, image.width, image.height);
          } finally {
            image.close();
          }
        })
        .catch(() => undefined);
    },
    close() {
      active = false;
      if (decoder && decoder.state !== "closed") decoder.close();
      canvas.width = 0;
    },
  };
}
