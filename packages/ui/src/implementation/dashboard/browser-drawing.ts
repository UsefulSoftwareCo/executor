import type { CanvasKit, GrDirectContext, SkPicture, Surface } from "canvaskit-wasm";
import type { Region } from "./browser-pixels.ts";

interface Clip {
  readonly rect: Region;
  readonly transform?: readonly number[];
  readonly radii?: readonly number[];
}
interface Layer {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly transform?: readonly number[];
  readonly clips: readonly Clip[];
  readonly opacity: number;
}
export interface PageFrame {
  readonly width: number;
  readonly height: number;
  readonly units: number;
  readonly layers: readonly Layer[];
  readonly regions: readonly Region[];
}
interface Picture {
  readonly data: Uint8Array;
  readonly parts: readonly (readonly [offset: number, resource: string])[];
  readonly drawing: SkPicture;
}

const loadKit = async () => {
  if (import.meta.env.SSR) throw new Error("Drawing needs a browser");
  const [start, file] = await Promise.all([
    import("canvaskit-wasm/full"),
    import("canvaskit-wasm/bin/full/canvaskit.wasm?url"),
  ]);
  return start.default({ locateFile: () => file.default });
};
interface Painter {
  readonly ck: CanvasKit;
  readonly gpu: GrDirectContext | undefined;
}
// external: A canvas keeps its first WebGL context, so a reconnected viewer has to use it again.
const painters = new WeakMap<HTMLCanvasElement, Promise<Painter>>();
const painterFor = (canvas: HTMLCanvasElement) => {
  const known = painters.get(canvas);
  if (known) return known;
  const made = loadKit().then((ck) => {
    const handle = ck.GetWebGLContext(canvas, { alpha: 0, antialias: 0 });
    return { ck, gpu: (handle && ck.MakeWebGLContext(handle)) || undefined };
  });
  painters.set(canvas, made);
  made.catch(() => painters.delete(canvas));
  return made;
};

const join = (pieces: readonly Uint8Array[]) => {
  const whole = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
};

// external: Skia reads matrices row by row, and Chromium writes them column by column.
const rows = (m: readonly number[]) =>
  Array.from({ length: 16 }, (_, i) => m[(i % 4) * 4 + (i >> 2)] ?? 0);

export function pageDrawing(canvas: HTMLCanvasElement, drawn: () => void, failed: () => void) {
  const resources = new Map<string, Uint8Array>();
  const pictures = new Map<string, Picture>();
  let surface: Surface | undefined;
  let frame: PageFrame | undefined;
  let asked: number | undefined;
  let closed = false;
  const keep = (event: Event) => event.preventDefault();
  const restart = () => {
    painters.delete(canvas);
    failed();
  };
  // external: A browser takes WebGL away when the graphics driver restarts.
  canvas.addEventListener("webglcontextlost", keep);
  canvas.addEventListener("webglcontextrestored", restart);

  const surfaceFor = ({ ck, gpu }: Painter, width: number, height: number) => {
    if (surface && canvas.width === width && canvas.height === height) return surface;
    surface?.delete();
    canvas.width = width;
    canvas.height = height;
    const made = gpu
      ? ck.MakeOnScreenGLSurface(gpu, width, height, ck.ColorSpace.SRGB)
      : ck.MakeSWCanvasSurface(canvas);
    if (!made) throw new Error("Missing drawing surface");
    surface = made;
    return made;
  };
  const draw = (painter: Painter) => {
    const { ck } = painter;
    asked = undefined;
    if (closed || !frame) return;
    const ratio = Math.max(1, window.devicePixelRatio);
    const target = surfaceFor(
      painter,
      Math.round(frame.width * ratio),
      Math.round(frame.height * ratio),
    );
    const to = target.getCanvas();
    to.clear(ck.WHITE);
    const paint = new ck.Paint();
    for (const { id, width, height, transform, clips, opacity } of frame.layers) {
      const picture = pictures.get(id);
      if (!picture || opacity <= 0) continue;
      to.save();
      to.scale(ratio / frame.units, ratio / frame.units);
      for (const { rect, transform: matrix, radii } of clips) {
        const area = ck.XYWHRect(rect.x, rect.y, rect.width, rect.height);
        const inverse = matrix && ck.M44.invert(rows(matrix));
        if (matrix && inverse) to.concat(rows(matrix));
        if (radii) to.clipRRect([...area, ...radii], ck.ClipOp.Intersect, true);
        else to.clipRect(area, ck.ClipOp.Intersect, true);
        if (inverse) to.concat(inverse);
      }
      if (transform) to.concat(rows(transform));
      const own = ck.LTRBRect(0, 0, width, height);
      to.clipRect(own, ck.ClipOp.Intersect, false);
      paint.setAlphaf(opacity);
      // external: Chromium's commands for a layer begin by clearing their surface.
      to.saveLayer(paint, own);
      to.drawPicture(picture.drawing);
      to.restore();
      to.restore();
    }
    paint.delete();
    target.flush();
    drawn();
  };

  return {
    resource(id: string, data: Uint8Array) {
      resources.set(id, data);
    },
    async picture(
      head: {
        readonly id: string;
        readonly start: number;
        readonly end: number;
        readonly parts: Picture["parts"];
      },
      changed: Uint8Array,
    ) {
      const { ck } = await painterFor(canvas);
      if (closed) return;
      const { id, start, end, parts } = head;
      const old = pictures.get(id);
      const data = old
        ? join([old.data.subarray(0, start), changed, old.data.subarray(old.data.length - end)])
        : changed;
      const pieces: Uint8Array[] = [];
      let from = 0;
      for (const [offset, resource] of parts) {
        const bytes = resources.get(resource);
        if (!bytes) throw new Error("Missing drawing resource");
        pieces.push(data.subarray(from, offset), bytes);
        from = offset;
      }
      pieces.push(data.subarray(from));
      const drawing = ck.MakePicture(join(pieces));
      if (!drawing) throw new Error("Unreadable drawing");
      old?.drawing.delete();
      pictures.set(id, { data, parts, drawing });
    },
    async frame(next: PageFrame) {
      const painter = next.layers.length ? await painterFor(canvas) : undefined;
      if (closed) return;
      frame = next;
      const shown = new Set(next.layers.map(({ id }) => id));
      for (const [id, { drawing }] of pictures)
        if (!shown.has(id)) {
          drawing.delete();
          pictures.delete(id);
        }
      const used = new Set(
        [...pictures.values()].flatMap(({ parts }) => parts.map(([, resource]) => resource)),
      );
      for (const id of resources.keys()) if (!used.has(id)) resources.delete(id);
      if (painter)
        asked ??= requestAnimationFrame(() => {
          try {
            draw(painter);
          } catch {
            failed();
          }
        });
    },
    close() {
      closed = true;
      canvas.removeEventListener("webglcontextlost", keep);
      canvas.removeEventListener("webglcontextrestored", restart);
      if (asked !== undefined) cancelAnimationFrame(asked);
      for (const { drawing } of pictures.values()) drawing.delete();
      surface?.delete();
    },
  };
}
