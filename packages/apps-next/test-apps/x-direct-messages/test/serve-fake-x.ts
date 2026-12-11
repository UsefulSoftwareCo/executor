import { Effect } from "effect";
import { deflateSync } from "node:zlib";
import { makeFakeX } from "./x-fake.ts";
import { clientSecret, friend, me } from "./fixture-users.ts";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

const png = (width: number, height: number) => {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rows.set([29, 155 - (y % 64), 240 - (x % 96)], y * (width * 3 + 1) + 1 + x * 3);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(rows))),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const port = Number(process.env["FAKE_X_PORT"] ?? 47_001);

const x = makeFakeX({
  users: [me, friend],
  appBearer: "app-bearer",
  clientSecret,
  rateLimits: { getDirectMessagesEvents: { limit: 3, windowSeconds: 5 } },
});

for (let index = 0; index < 5; index++)
  x.addMessage({
    from: index % 2 === 0 ? friend.id : me.id,
    to: index % 2 === 0 ? me.id : friend.id,
    text: `message ${index}`,
    createdAt: new Date(Date.UTC(2026, 10, 1, 12) + index * 60_000).toISOString(),
  });
x.addMessage({
  from: friend.id,
  to: me.id,
  text: "a photo",
  createdAt: "2026-11-02T10:00:00.000Z",
  media: [{ contentType: "image/png", bytes: png(240, 160) }],
});

const control = (request: Request) =>
  Effect.gen(function* () {
    const url = new URL(request.url);
    if (url.pathname === "/_fake/ledger") return Response.json(x.ledger);
    if (url.pathname === "/_fake/message" && request.method === "POST") {
      const input = (yield* Effect.promise(() => request.json())) as { text: string };
      const event = x.addMessage({
        from: friend.id,
        to: me.id,
        text: input.text,
        createdAt: new Date().toISOString(),
      });
      return Response.json(yield* x.delivery(event, me.id));
    }
    return yield* x.serve(request);
  });

interface BunServe {
  readonly serve: (options: {
    readonly hostname: string;
    readonly port: number;
    readonly fetch: (request: Request) => Promise<Response>;
  }) => unknown;
}

(globalThis as unknown as { readonly Bun: BunServe }).Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch: (request) => Effect.runPromise(control(request)),
});
console.log(`fake X on http://127.0.0.1:${port}`);
