import { gunzipSync, gzipSync } from "node:zlib";
import { type ListingUse, type PageRoom, toolPageBody, type ToolPage } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

type Bytes = Uint8Array<ArrayBuffer>;

const wholeBytes = 1024 * 1024;
const unpackedWhileSent = 512 * 1024;
const idleMillis = 1_000;

const joined = (pieces: ReadonlyArray<Bytes>, length: number) => {
  const whole = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  return whole;
};

const total = (pieces: ReadonlyArray<Bytes>) =>
  pieces.reduce((sum, piece) => sum + piece.byteLength, 0);

const sentAndPackedWhileIdle = (pieces: Array<Bytes>, room: PageRoom) => {
  let left = pieces;
  let packed = false;
  let takes = 0;
  const packWhenIdle: Effect.Effect<void> = Effect.gen(function* () {
    let before = -1;
    while (left.length > 0) {
      if (takes === before) {
        left = left.map((piece) => Uint8Array.from(gzipSync(piece, { level: 1 })));
        packed = true;
        return yield* room.shrunk(total(left) + unpackedWhileSent);
      }
      before = takes;
      yield* Effect.sleep(idleMillis);
    }
  });
  return new ReadableStream<Bytes>(
    {
      start: () => {
        Effect.runFork(packWhenIdle);
      },
      pull: async (controller) => {
        takes += 1;
        await Effect.runPromise(room.taken);
        const [next, ...rest] = left;
        left = rest;
        if (next !== undefined)
          return controller.enqueue(packed ? Uint8Array.from(gunzipSync(next)) : next);
        controller.close();
        return Effect.runPromise(room.sent);
      },
      cancel: () => {
        left = [];
        return Effect.runPromise(room.sent);
      },
    },
    { highWaterMark: 0 },
  );
};

// external: workerd drops the content-length of a streamed answer unless its body is a FixedLengthStream.
const withLength = (body: ReadableStream<Bytes>, length: number) => {
  const { FixedLengthStream } = globalThis as {
    readonly FixedLengthStream?: new (length: number) => TransformStream<Bytes, Bytes>;
  };
  if (FixedLengthStream === undefined) return body;
  const exact = new FixedLengthStream(length);
  void body.pipeTo(exact.writable).catch(() => undefined);
  return exact.readable;
};

export const toolPageResponse = (page: ToolPage, room: ListingUse) =>
  Effect.gen(function* () {
    const pieces: Array<Bytes> = [];
    yield* toolPageBody(page, (piece) => Effect.sync(() => pieces.push(piece)));
    const contentLength = total(pieces);
    const contentType = "application/json";
    if (contentLength <= wholeBytes)
      return HttpServerResponse.uint8Array(joined(pieces, contentLength), { contentType });
    const sending = yield* room.written(contentLength);
    return HttpServerResponse.raw(
      withLength(sentAndPackedWhileIdle(pieces, sending), contentLength),
      {
        contentType,
        contentLength,
      },
    );
  });
