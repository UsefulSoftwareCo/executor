import { expect } from "@effect/vitest";

const signatures: Readonly<Record<string, ReadonlyArray<number>>> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/gif": [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  "image/jpeg": [0xff, 0xd8, 0xff, 0xe0],
};

export const sentFnv1a = (mediaKey: string, size: number, mediaType: string) => {
  const mediaId = mediaKey.slice(mediaKey.indexOf("_") + 1);
  const seed = Number(BigInt(mediaId) % 251n);
  const signature = signatures[mediaType] ?? [];
  let hash = 2166136261;
  for (let index = 0; index < size; index++) {
    const byte = index < signature.length ? signature[index]! : (index * 31 + seed) & 255;
    hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

export interface Reading {
  readonly at: number;
  readonly received: number | null;
}

export const expectProgressWhileXSends = (
  progress: ReadonlyArray<Reading>,
  xServedAt: number,
  paced: { readonly chunks: number; readonly interval_ms: number },
  size: number,
) => {
  const xFinishesAt = xServedAt + paced.chunks * paced.interval_ms;
  const first = progress.find(
    (reading) => reading.received !== null && reading.received > 0 && reading.received < size,
  );
  const shown = JSON.stringify({
    xServedAt,
    xFinishesAt,
    firstAt: first?.at ?? null,
    firstReceived: first?.received ?? null,
  });
  expect(first, `the app counted bytes while X was still sending: ${shown}`).toBeDefined();
  expect(first!.at, `the app counted bytes while X was still sending: ${shown}`).toBeLessThan(
    xServedAt + 0.75 * (xFinishesAt - xServedAt),
  );
};
