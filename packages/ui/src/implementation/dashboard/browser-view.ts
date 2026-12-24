import { pagePixels } from "./browser-pixels.ts";

export const viewType = "application/vnd.executor.view";

const maxPacket = 4 * 1024 * 1024;
const maxWhole = 128 * 1024 * 1024;

export function packets(receive: (kind: number, bytes: Uint8Array<ArrayBuffer>) => void) {
  const header = new Uint8Array(5);
  let offset = 0;
  let payload: Uint8Array<ArrayBuffer> | undefined;
  let earlier: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const complete = (kind: number, bytes: Uint8Array<ArrayBuffer>) => {
    size += bytes.length;
    if (size > maxWhole) throw new Error("Invalid viewer packet");
    if (kind === 4) return void earlier.push(bytes);
    const whole = earlier.length ? new Uint8Array(size) : bytes;
    if (earlier.length) {
      let at = 0;
      for (const piece of [...earlier, bytes]) {
        whole.set(piece, at);
        at += piece.length;
      }
      earlier = [];
    }
    size = 0;
    receive(kind, whole);
  };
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
        const bytes = payload;
        payload = undefined;
        complete(header[0]!, bytes);
      } else {
        const length = new DataView(header.buffer).getUint32(1);
        if (length === 0 || length > maxPacket) throw new Error("Invalid viewer packet");
        payload = new Uint8Array(length);
      }
    }
  };
}

export function pageView(
  canvas: HTMLCanvasElement,
  message: (value: unknown) => void,
  displayed: (width: number, height: number) => void,
  failed: () => void,
) {
  let page: { readonly width: number; readonly height: number } | undefined;
  let closed = false;
  let visible = "";
  const show = () => {
    if (closed || !page || !canvas.width) return;
    const { width, height } = page;
    if (visible === width + "x" + height) return;
    visible = width + "x" + height;
    window.clearTimeout(timeout);
    canvas.hidden = false;
    displayed(width, height);
  };
  const timeout = window.setTimeout(failed, 10_000);
  const pixels = pagePixels(canvas, show, failed);
  const text = new TextDecoder();
  return {
    overloaded: pixels.overloaded,
    push: packets((kind, bytes) => {
      if (kind === 1 || kind === 2) return pixels.video(kind === 1, bytes);
      if (kind === 3) return pixels.still(bytes);
      if (kind !== 0) throw new Error("Invalid viewer packet");
      const event = JSON.parse(text.decode(bytes));
      if (typeof event.codec === "string") pixels.codec(event.codec);
      if (typeof event.width === "number" && typeof event.height === "number") {
        page = { width: event.width, height: event.height };
        show();
      }
      message(event);
    }),
    close() {
      closed = true;
      window.clearTimeout(timeout);
      pixels.close();
      canvas.hidden = true;
    },
  };
}
