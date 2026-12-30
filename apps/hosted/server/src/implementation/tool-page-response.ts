import { toolPageBody, type ToolPage } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

type Bytes = Uint8Array<ArrayBuffer>;

const wholeBytes = 1024 * 1024;

const joined = (pieces: ReadonlyArray<Bytes>, length: number) => {
  const whole = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  return whole;
};

const releasedAsSent = (pieces: Array<Bytes>) =>
  new ReadableStream<Bytes>(
    {
      pull: (controller) => {
        const piece = pieces.shift();
        if (piece === undefined) controller.close();
        else controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 },
  );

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

export const toolPageResponse = (page: ToolPage) =>
  Effect.map(toolPageBody(page), (pieces) => {
    const contentType = "application/json";
    const contentLength = pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
    return contentLength > wholeBytes
      ? HttpServerResponse.raw(withLength(releasedAsSent(pieces), contentLength), {
          contentType,
          contentLength,
        })
      : HttpServerResponse.uint8Array(joined(pieces, contentLength), { contentType });
  });
