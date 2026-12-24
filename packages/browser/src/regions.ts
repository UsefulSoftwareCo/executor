export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
interface Placed {
  readonly rect: Rect;
  readonly transform?: readonly number[];
}
interface Unsupported {
  readonly width: number;
  readonly height: number;
  readonly transform?: readonly number[];
  readonly clips: readonly Placed[];
  readonly unsupported?: "content" | "effect" | "motion";
}

const maxRegions = 16;
const step = 64;

const edges = ({ x, y, width, height }: Rect) => [x, y, x + width, y + height] as const;
const between = (left: number, top: number, right: number, bottom: number): Rect | undefined =>
  right > left && bottom > top
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : undefined;

const intersect = (a: Rect, b: Rect) => {
  const [al, at, ar, ab] = edges(a);
  const [bl, bt, br, bb] = edges(b);
  return between(Math.max(al, bl), Math.max(at, bt), Math.min(ar, br), Math.min(ab, bb));
};

export const union = (rects: readonly Rect[]) => {
  const all = rects.map(edges);
  return between(
    Math.min(...all.map(([left]) => left)),
    Math.min(...all.map(([, top]) => top)),
    Math.max(...all.map(([, , right]) => right)),
    Math.max(...all.map(([, , , bottom]) => bottom)),
  );
};

const boxAround = ({ rect, transform: m }: Placed): Rect | undefined => {
  if (!m) return rect;
  const at = (i: number) => m[i] ?? 0;
  const [left, top, right, bottom] = edges(rect);
  const points = [];
  for (const x of [left, right])
    for (const y of [top, bottom]) {
      const w = at(3) * x + at(7) * y + at(15);
      if (w <= 0) return undefined;
      points.push({
        x: (at(0) * x + at(4) * y + at(12)) / w,
        y: (at(1) * x + at(5) * y + at(13)) / w,
      });
    }
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};

const outward = (rect: Rect) => {
  const [left, top, right, bottom] = edges(rect);
  const [x, y] = [Math.floor(left), Math.floor(top)];
  return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
};

export const pixelRegions = (
  layers: readonly Unsupported[],
  page: Rect,
  units = 1,
): readonly Rect[] => {
  const view = { x: 0, y: 0, width: page.width * units, height: page.height * units };
  const regions: Rect[] = [];
  for (const { unsupported, width, height, transform, clips } of layers) {
    if (!unsupported) continue;
    const own = { rect: { x: 0, y: 0, width, height }, ...(transform && { transform }) };
    let seen: Rect | undefined =
      unsupported === "motion" ? view : intersect(view, boxAround(own) ?? view);
    for (const clip of clips) seen &&= intersect(seen, boxAround(clip) ?? view);
    if (!seen) continue;
    const { x, y } = seen;
    regions.push(
      outward({
        x: x / units,
        y: y / units,
        width: seen.width / units,
        height: seen.height / units,
      }),
    );
  }
  const apart = regions.filter(
    (a, i) =>
      !regions.some((b, k) => {
        const shared = k !== i && intersect(a, b);
        return shared && shared.width === a.width && shared.height === a.height
          ? k < i || b.width > a.width || b.height > a.height
          : false;
      }),
  );
  const whole = apart.length > maxRegions && union(apart);
  return whole ? [whole] : apart;
};

// external: A video encoder starts over with a full picture whenever its size changes.
export const cropAround = (
  regions: readonly Rect[],
  page: Rect,
  current?: Rect,
): Rect | undefined => {
  const needed = regions.length ? union(regions) : undefined;
  if (!needed) return undefined;
  const [left, top, right, bottom] = edges(needed);
  const grown = {
    x: Math.floor(left / step) * step,
    y: Math.floor(top / step) * step,
    right: Math.ceil(right / step) * step,
    bottom: Math.ceil(bottom / step) * step,
  };
  const next = intersect(between(grown.x, grown.y, grown.right, grown.bottom) ?? page, page);
  if (!next || !current) return next;
  const kept = intersect(current, page);
  const covers =
    kept?.width === current.width &&
    kept.height === current.height &&
    left >= current.x &&
    top >= current.y &&
    right <= current.x + current.width &&
    bottom <= current.y + current.height;
  return covers && current.width * current.height <= 2 * next.width * next.height ? current : next;
};
