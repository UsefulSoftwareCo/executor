import { promisify } from "node:util";
import { crc32, deflate, inflate } from "node:zlib";
import type { Rect } from "./regions.ts";

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const maxBytes = 3840 * 2880 * 4 + 2880;

export const pngSize = (png: Buffer) => ({
  width: png.readUInt32BE(16),
  height: png.readUInt32BE(20),
});

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};

const restore = (row: Buffer, above: Buffer, filter: number, step: number) => {
  for (let i = 0; i < row.length; i++) {
    const left = i >= step ? row[i - step]! : 0;
    const up = above[i]!;
    let guess = 0;
    if (filter === 1) guess = left;
    else if (filter === 2) guess = up;
    else if (filter === 3) guess = (left + up) >> 1;
    else {
      const corner = i >= step ? above[i - step]! : 0;
      const [a, b, c] = [
        Math.abs(up - corner),
        Math.abs(left - corner),
        Math.abs(left + up - 2 * corner),
      ];
      guess = a <= b && a <= c ? left : b <= c ? up : corner;
    }
    row[i] = row[i]! + guess;
  }
};

// external: Asking Chromium for a clipped screenshot moves the live page for a moment.
export const cropPng = async (png: Buffer, { x, y, width, height }: Rect) => {
  const size = pngSize(png);
  if (x === 0 && y === 0 && width === size.width && height === size.height) return png;
  const step = png[25] === 6 ? 4 : png[25] === 2 ? 3 : undefined;
  const fits = x >= 0 && y >= 0 && x + width <= size.width && y + height <= size.height;
  if (!step || png[24] !== 8 || png[28] !== 0 || !fits) throw new Error("Unexpected screenshot");
  const packed: Buffer[] = [];
  for (let at = signature.length; at + 12 <= png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      packed.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = await promisify(inflate)(Buffer.concat(packed), { maxOutputLength: maxBytes });
  const stride = size.width * step;
  const cut = Buffer.alloc((width * step + 1) * height);
  let above: Buffer = Buffer.alloc(stride);
  for (let line = 0; line < y + height; line++) {
    const from = line * (stride + 1);
    const row = raw.subarray(from + 1, from + 1 + stride);
    const filter = raw[from]!;
    if (filter) restore(row, above, filter, step);
    above = row;
    if (line >= y) row.copy(cut, (line - y) * (width * step + 1) + 1, x * step, (x + width) * step);
  }
  const header = Buffer.from(png.subarray(16, 29));
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", await promisify(deflate)(cut)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
