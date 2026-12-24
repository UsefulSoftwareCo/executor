import { promisify } from "node:util";
import { deflateRaw } from "node:zlib";
import { Schema } from "effect";
import type { Frame, Page } from "playwright";
import { bounded } from "./live-profiles.ts";
import { pixelRegions, type Rect } from "./regions.ts";

const Transform = Schema.optionalKey(Schema.Array(Schema.Finite));
const Layers = Schema.Struct({
  layers: Schema.Array(
    Schema.Struct({
      layerId: Schema.String,
      width: Schema.Finite,
      height: Schema.Finite,
      transform: Transform,
      clips: Schema.Array(
        Schema.Struct({
          rect: Schema.Struct({
            x: Schema.Finite,
            y: Schema.Finite,
            width: Schema.Finite,
            height: Schema.Finite,
          }),
          transform: Transform,
          radii: Schema.optionalKey(Schema.Array(Schema.Finite)),
        }),
      ),
      opacity: Schema.Finite,
      picture: Schema.optionalKey(
        Schema.Struct({
          data: Schema.String,
          parts: Schema.Array(Schema.Struct({ offset: Schema.Int, resourceId: Schema.String })),
        }),
      ),
      unsupported: Schema.optionalKey(Schema.Literals(["content", "effect", "motion"])),
    }),
  ),
});
const decodeLayers = Schema.decodeUnknownSync(Layers);
const Viewport = Schema.Struct({ clientWidth: Schema.Finite });
const decodeMetrics = Schema.decodeUnknownSync(
  Schema.Struct({ visualViewport: Viewport, cssVisualViewport: Viewport }),
);
const decodeResource = Schema.decodeUnknownSync(Schema.Struct({ data: Schema.String }));

interface Picture {
  readonly data: Buffer;
  readonly parts: readonly (readonly [offset: number, resource: string])[];
}

export const packets = { resource: 4, picture: 5, frame: 6 } as const;

const pack = async (data: Buffer): Promise<readonly [packed: boolean, data: Buffer]> => {
  if (data.length < 120) return [false, data];
  const smaller = await promisify(deflateRaw)(data);
  return smaller.length < data.length ? [true, smaller] : [false, data];
};

const labelled = async (facts: object, data: Buffer) => {
  const [packed, bytes] = await pack(data);
  const head = Buffer.from(JSON.stringify({ ...facts, packed }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  return Buffer.concat([length, head, bytes]);
};

const unchanged = (a: Buffer, b: Buffer) => {
  const most = Math.min(a.length, b.length);
  let start = 0;
  while (start < most && a[start] === b[start]) start++;
  let end = 0;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { start, end };
};

export const drawPage = async (
  page: Page,
  view: {
    readonly size: () => { readonly width: number; readonly height: number };
    readonly ready: () => boolean;
    readonly send: (kind: number, data: Buffer) => void;
    readonly regions: (regions: readonly Rect[]) => void;
    readonly failed: () => void;
  },
) => {
  const cdp = await page.context().newCDPSession(page);
  const call = (method: string, params: object = {}): Promise<unknown> =>
    bounded(Reflect.apply(cdp.send, cdp, [method, params]), 8000);
  const pictures = new Map<string, Picture>();
  const resources = new Set<string>();
  let supported = true;
  let documents = 0;
  let last = "";
  let dirty = false;
  let running = false;
  let fresh = true;
  let failures = 0;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;

  const step = async () => {
    const size = view.size();
    const document = documents;
    // external: Chromium starts its layer and resource ids over in a new document.
    const named = (id: string) => document + ":" + id;
    const params = fresh ? { full: true } : {};
    fresh = false;
    const [captured, metrics] = await Promise.all([
      call("LayerTree.captureExecutorLayers", params),
      call("Page.getLayoutMetrics"),
    ]);
    const { layers } = decodeLayers(captured);
    // external: Layers are measured in pixels of the screen in a window, and in pixels of the page without one.
    const { visualViewport, cssVisualViewport } = decodeMetrics(metrics);
    const units = visualViewport.clientWidth / cssVisualViewport.clientWidth || 1;
    let sent = false;
    for (const { layerId, picture } of layers) {
      if (!picture) continue;
      const id = named(layerId);
      const parts = picture.parts.map((part) => [part.offset, named(part.resourceId)] as const);
      for (const { resourceId } of picture.parts) {
        const resource = named(resourceId);
        if (resources.has(resource)) continue;
        const { data } = decodeResource(
          await call("LayerTree.getExecutorResource", { resourceId }),
        );
        resources.add(resource);
        view.send(packets.resource, await labelled({ id: resource }, Buffer.from(data, "base64")));
      }
      const data = Buffer.from(picture.data, "base64");
      const { start, end } = unchanged(pictures.get(id)?.data ?? Buffer.alloc(0), data);
      view.send(
        packets.picture,
        await labelled({ id, start, end, parts }, data.subarray(start, data.length - end)),
      );
      pictures.set(id, { data, parts });
      sent = true;
    }
    if (document !== documents) return;
    const shown = new Set(layers.map(({ layerId }) => named(layerId)));
    for (const id of pictures.keys()) if (!shown.has(id)) pictures.delete(id);
    const used = new Set(
      [...pictures.values()].flatMap(({ parts }) => parts.map(([, resource]) => resource)),
    );
    for (const id of resources) if (!used.has(id)) resources.delete(id);
    const regions = pixelRegions(layers, { x: 0, y: 0, ...size }, units);
    const frame = JSON.stringify({
      ...size,
      units,
      layers: layers
        .filter(({ layerId }) => pictures.has(named(layerId)))
        .map(({ layerId, width, height, transform, clips, opacity }) => ({
          id: named(layerId),
          width,
          height,
          transform,
          clips,
          opacity,
        })),
      regions,
    });
    view.regions(regions);
    if (!sent && frame === last) return;
    last = frame;
    view.send(packets.frame, await labelled({}, Buffer.from(frame)));
  };

  const kick = async () => {
    if (running) return;
    running = true;
    try {
      while (dirty && supported && !closed && view.ready()) {
        dirty = false;
        await step();
        failures = 0;
      }
    } catch {
      if (closed) return;
      if (++failures > 20) return view.failed();
      // external: A document has no layers until its first frame, and its ids end with it.
      fresh = true;
      clearTimeout(retry);
      retry = setTimeout(change, 100);
    } finally {
      running = false;
    }
  };
  function change() {
    if (closed) return;
    dirty = true;
    void kick();
  }

  const watch = async () => {
    documents++;
    fresh = true;
    // external: Chromium turns this domain off for every new document.
    await call("LayerTree.disable").catch(() => undefined);
    await call("DOM.enable");
    await call("LayerTree.enable");
  };
  const navigated = (frame: Frame) => {
    if (supported && frame === page.mainFrame())
      void watch().then(change, () => {
        if (!closed) view.failed();
      });
  };

  Reflect.apply(cdp.on, cdp, ["LayerTree.layerTreeDidChange", change]);
  await watch();
  try {
    await call("LayerTree.captureExecutorLayers");
  } catch (error) {
    supported = !(error instanceof Error && error.message.includes("wasn't found"));
  }
  fresh = true;
  if (supported) page.on("framenavigated", navigated);
  else await call("LayerTree.disable").catch(() => undefined);

  return {
    supported,
    change() {
      if (supported) return change();
      const size = view.size();
      const regions = [{ x: 0, y: 0, ...size }];
      const frame = Buffer.from(JSON.stringify({ ...size, units: 1, layers: [], regions }));
      void labelled({}, frame).then((data) => view.send(packets.frame, data));
      view.regions(regions);
    },
    resume: () => void kick(),
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(retry);
      page.off("framenavigated", navigated);
      void cdp.detach().catch(() => undefined);
    },
  };
};
