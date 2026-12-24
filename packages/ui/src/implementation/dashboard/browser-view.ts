import { pageDrawing, type PageFrame } from "./browser-drawing.ts";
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
    if (kind === 7) return void earlier.push(bytes);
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

const unpack = async (data: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(
    await new Response(
      new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")),
    ).arrayBuffer(),
  );

export function pageView(
  surfaces: { readonly drawing: HTMLCanvasElement; readonly pixels: HTMLCanvasElement },
  message: (value: unknown) => void,
  displayed: (width: number, height: number) => void,
  failed: () => void,
) {
  let page: PageFrame | undefined;
  let closed = false;
  let visible = "";
  const show = () => {
    if (closed || !page) return;
    const { width, height } = page;
    if (visible === width + "x" + height) return;
    visible = width + "x" + height;
    window.clearTimeout(timeout);
    surfaces.drawing.hidden = surfaces.pixels.hidden = false;
    displayed(width, height);
  };
  const timeout = window.setTimeout(failed, 10_000);
  const pixels = pagePixels(surfaces.pixels, show, failed);
  const drawing = pageDrawing(surfaces.drawing, show, failed);
  const text = new TextDecoder();
  const labelled = async (data: Uint8Array<ArrayBuffer>) => {
    const end = 4 + new DataView(data.buffer, data.byteOffset).getUint32(0);
    const head = JSON.parse(text.decode(data.subarray(4, end)));
    const rest = data.subarray(end);
    return { head, data: head.packed ? await unpack(rest) : rest };
  };
  let turn = Promise.resolve();
  const inOrder = (run: () => Promise<void>) => {
    turn = turn.then(() => (closed ? undefined : run()));
    turn.catch(() => {
      if (!closed) failed();
    });
  };
  return {
    overloaded: pixels.overloaded,
    push: packets((kind, bytes) => {
      if (kind === 0) {
        const event = JSON.parse(text.decode(bytes));
        if (typeof event.codec === "string") pixels.codec(event.codec);
        if ("probe" in event) return inOrder(async () => message(event));
        return message(event);
      }
      if (kind === 1 || kind === 2) return pixels.video(kind === 1, bytes);
      if (kind === 3) return pixels.still(bytes);
      if (kind < 4 || kind > 6) throw new Error("Invalid viewer packet");
      inOrder(async () => {
        const { head, data } = await labelled(bytes);
        if (kind === 4) return drawing.resource(head.id, data);
        if (kind === 5) return drawing.picture(head, data);
        const next: PageFrame = JSON.parse(text.decode(data));
        await drawing.frame(next);
        page = next;
        pixels.regions(next, next.regions);
      });
    }),
    close() {
      closed = true;
      window.clearTimeout(timeout);
      pixels.close();
      drawing.close();
      surfaces.drawing.hidden = surfaces.pixels.hidden = true;
    },
  };
}
