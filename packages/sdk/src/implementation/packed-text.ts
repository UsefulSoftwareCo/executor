import { Effect, Schema } from "effect";

export class PackedTextInvalid extends Schema.TaggedError<PackedTextInvalid>()(
  "PackedTextInvalid",
  {},
) {}

type Bytes = Uint8Array<ArrayBuffer>;

const sliceChars = 256 * 1024;
const partChars = 1024 * 1024;
const highSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

const sliceEnd = (text: string, from: number, chars: number) => {
  const next = Math.min(from + chars, text.length);
  return next < text.length && highSurrogate(text.charCodeAt(next - 1)) ? next - 1 : next;
};
const encoded = (pieces: Iterable<string>) => {
  const encoder = new TextEncoder();
  const left = pieces[Symbol.iterator]();
  return new ReadableStream<Bytes>(
    {
      pull: (controller) => {
        const { done, value } = left.next();
        if (done === true) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
    },
    { highWaterMark: 0 },
  );
};
const utf8 = (text: string) => {
  const encoder = new TextEncoder();
  let at = 0;
  return new ReadableStream<Bytes>(
    {
      pull: (controller) => {
        if (at >= text.length) return controller.close();
        const end = sliceEnd(text, at, sliceChars);
        controller.enqueue(encoder.encode(text.slice(at, end)));
        at = end;
      },
    },
    { highWaterMark: 0 },
  );
};
export function* textParts(text: string) {
  for (let at = 0; at < text.length;) {
    const end = sliceEnd(text, at, partChars);
    yield text.slice(at, end);
    at = end;
  }
}
const only = (bytes: Bytes) => new Response(bytes).body ?? new ReadableStream<Bytes>();

const packed = (body: ReadableStream<Bytes>) =>
  new Response(body.pipeThrough(new CompressionStream("gzip"))).bytes();
const unpacked = (body: Uint8Array) =>
  new Response(only(Uint8Array.from(body)).pipeThrough(new DecompressionStream("gzip")));

export const gzipText = (text: string) =>
  Effect.tryPromise({ try: () => packed(utf8(text)), catch: () => new PackedTextInvalid() });
export const gzipPieces = (pieces: Iterable<string>) =>
  Effect.tryPromise({ try: () => packed(encoded(pieces)), catch: () => new PackedTextInvalid() });
const keepingMarks = new TextDecoder("utf-8", { ignoreBOM: true });
export const gunzipText = (body: Uint8Array) =>
  Effect.tryPromise({
    try: async () => keepingMarks.decode(await unpacked(body).bytes()),
    catch: () => new PackedTextInvalid(),
  });

// external: a gzip body ends with its unpacked size, as four little-endian bytes.
export const gzippedBytes = (body: Uint8Array) =>
  body.byteLength < 4
    ? 0
    : new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(
        body.byteLength - 4,
        true,
      );
