export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export async function viewerCodecs() {
  if (typeof VideoDecoder === "undefined") return [];
  const codecs = ["avc1.42E033", "avc1.42E028", "vp8"];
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
  const picture = document.createElement("canvas");
  picture.width = 0;
  const latest = picture.getContext("2d");
  if (!context || !latest) throw new Error("Missing viewer surface");
  let page = { width: 1, height: 1 };
  let regions: readonly Region[] = [];
  let active = true;
  let revision = 0;
  let refined = 0;
  let pressure = false;
  let decoder: VideoDecoder | undefined;
  const places = new Map<number, readonly number[]>();

  const paint = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!regions.length || !picture.width) return;
    context.save();
    context.beginPath();
    const [across, down] = [canvas.width / page.width, canvas.height / page.height];
    for (const { x, y, width, height } of regions)
      context.rect(x * across, y * down, width * across, height * down);
    context.clip();
    context.drawImage(picture, 0, 0);
    context.restore();
  };
  const put = (image: VideoFrame | ImageBitmap, place: readonly number[]) => {
    const [x = 0, y = 0, width = 0, height = 0, w = 0, h = 0] = place;
    if (picture.width !== w || picture.height !== h) {
      picture.width = canvas.width = w;
      picture.height = canvas.height = h;
    }
    latest.drawImage(image, x, y);
    // external: 4:2:0 video can lose the last row or column of an odd-sized page.
    if (x + width + 1 === w) latest.drawImage(picture, w - 2, y, 1, height, w - 1, y, 1, height);
    if (y + height + 1 === h) latest.drawImage(picture, x, h - 2, w - x, 1, x, h - 1, w - x, 1);
    paint();
    shown();
  };
  const decode = (codec: string) => {
    if (decoder && decoder.state !== "closed") decoder.close();
    places.clear();
    const mine = new VideoDecoder({
      error: failed,
      output(frame) {
        try {
          const place = places.get(frame.timestamp);
          places.delete(frame.timestamp);
          if (active && mine === decoder && place && frame.timestamp > refined) put(frame, place);
        } finally {
          frame.close();
        }
      },
    });
    mine.configure({ codec, optimizeForLatency: true });
    decoder = mine;
  };
  const read = (data: Uint8Array<ArrayBuffer>) => {
    const head = new DataView(data.buffer, data.byteOffset, 12);
    return {
      place: Array.from({ length: 6 }, (_, i) => head.getUint16(2 * i)),
      data: data.subarray(12),
    };
  };
  return {
    codec: decode,
    regions(size: { readonly width: number; readonly height: number }, next: readonly Region[]) {
      page = size;
      regions = next;
      paint();
      if (picture.width) shown();
    },
    overloaded() {
      const value = pressure;
      pressure = false;
      return value;
    },
    video(key: boolean, bytes: Uint8Array<ArrayBuffer>) {
      if (!decoder) return;
      if (decoder.decodeQueueSize >= 3) pressure = true;
      if (decoder.decodeQueueSize > 8) throw new Error("Video decoder stalled");
      const { place, data } = read(bytes);
      revision = Math.max(revision + 1, Math.round(performance.now() * 1000));
      places.set(revision, place);
      decoder.decode(
        new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: revision, data }),
      );
    },
    still(bytes: Uint8Array<ArrayBuffer>) {
      const { place, data } = read(bytes);
      const at = revision;
      void createImageBitmap(new Blob([data], { type: "image/png" }))
        .then((image) => {
          try {
            if (!active || at !== revision) return;
            refined = at;
            put(image, place);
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
