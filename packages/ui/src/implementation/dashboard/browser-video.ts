export const videoType = "application/vnd.executor.video";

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

export function packets(receive: (kind: number, bytes: Uint8Array<ArrayBuffer>) => void) {
  const header = new Uint8Array(5);
  let offset = 0;
  let payload: Uint8Array<ArrayBuffer> | undefined;
  return (chunk: Uint8Array) => {
    let pos = 0;
    while (pos < chunk.length) {
      const destination = payload ?? header;
      const count = Math.min(chunk.length - pos, destination.length - offset);
      destination.set(chunk.subarray(pos, pos + count), offset);
      pos += count;
      offset += count;
      if (offset !== destination.length) continue;
      offset = 0;
      if (payload) {
        receive(header[0]!, payload);
        payload = undefined;
      } else {
        const length = new DataView(header.buffer).getUint32(1);
        if (length === 0 || length > 4 * 1024 * 1024) throw new Error("Invalid video packet");
        payload = new Uint8Array(length);
      }
    }
  };
}

export function videoPlayback(
  canvas: HTMLCanvasElement,
  message: (value: unknown) => void,
  displayed: (width: number, height: number) => void,
  failed: () => void,
) {
  const context = canvas.getContext("2d", { alpha: false, desynchronized: true });
  if (!context) throw new Error("Missing video surface");
  let active = true;
  let revision = 0;
  let refined = 0;
  let pressure = false;
  const draw = (image: VideoFrame | ImageBitmap, w: number, h: number) => {
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    context.drawImage(image, 0, 0);
  };
  let visible = false;
  let width = 0;
  let height = 0;
  const timeout = window.setTimeout(failed, 5000);
  const decoder = new VideoDecoder({
    error: failed,
    output(frame) {
      try {
        if (!active || frame.timestamp <= refined) return;
        // external: 4:2:0 video can lose the last row or column of an odd-sized viewport.
        const w = frame.displayWidth;
        const h = frame.displayHeight;
        const padX = w + 1 === width;
        const padY = h + 1 === height;
        draw(frame, padX ? width : w, padY ? height : h);
        if (padX) context.drawImage(canvas, w - 1, 0, 1, h, w, 0, 1, h);
        if (padY) context.drawImage(canvas, 0, h - 1, canvas.width, 1, 0, h, canvas.width, 1);
        if (!visible) {
          visible = true;
          window.clearTimeout(timeout);
          canvas.hidden = false;
          displayed(width, height);
        }
      } finally {
        frame.close();
      }
    },
  });
  const text = new TextDecoder();
  return {
    overloaded() {
      const value = pressure;
      pressure = false;
      return value;
    },
    push: packets((kind, data) => {
      if (kind === 0) {
        const event = JSON.parse(text.decode(data));
        if (typeof event.width === "number" && typeof event.height === "number") {
          width = event.width;
          height = event.height;
          if (visible) displayed(width, height);
        }
        if (typeof event.codec === "string") {
          decoder.configure({ codec: event.codec, optimizeForLatency: true });
        }
        message(event);
        return;
      }
      if (kind === 3) {
        if (!visible) return;
        const at = revision;
        void createImageBitmap(new Blob([data], { type: "image/png" }))
          .then((image) => {
            try {
              if (!active || at !== revision) return;
              draw(image, image.width, image.height);
              refined = at;
            } finally {
              image.close();
            }
          })
          .catch(() => undefined);
        return;
      }
      if (kind !== 1 && kind !== 2) throw new Error("Invalid frame type");
      if (decoder.decodeQueueSize >= 3) pressure = true;
      if (decoder.decodeQueueSize > 8) throw new Error("Video decoder stalled");
      revision = Math.max(revision + 1, Math.round(performance.now() * 1000));
      decoder.decode(
        new EncodedVideoChunk({
          type: kind === 1 ? "key" : "delta",
          timestamp: revision,
          data,
        }),
      );
    }),
    close() {
      active = false;
      window.clearTimeout(timeout);
      if (decoder.state !== "closed") decoder.close();
      canvas.hidden = true;
      canvas.width = 0;
    },
  };
}
