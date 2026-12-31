import { Hash, Option, Schema, Stream } from "effect";
import * as Sse from "effect/encoding/Sse";
import { HttpBody, HttpServerResponse } from "effect/http";

export const quietStreamsFor = (setting: string) => {
  const shares = new Map(
    setting.split(",").map((entry): readonly [string, number] => {
      const [program = "", share] = entry.split("=");
      return [program, Number(share ?? 0)];
    }),
  );
  return (
    method: string | undefined,
    userAgent: string | undefined,
    organization: string | undefined,
  ) => {
    if (method !== "subscriptions/listen") return false;
    const program = userAgent?.split("/")[0]?.trim() ?? "";
    const share = shares.get(program) ?? shares.get("*") ?? 0;
    return (Hash.string(organization ?? "") >>> 0) % 100 < share;
  };
};

const heldBytes = 64 * 1024;
const Acknowledgement = Schema.fromJsonString(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    method: Schema.Literal("notifications/subscriptions/acknowledged"),
    params: Schema.Struct({ _meta: Schema.Json, notifications: Schema.Json }),
  }),
);

const announcingNothing = (event: string) =>
  Option.map(
    Schema.decodeOption(Acknowledgement)(event),
    ({ params, ...message }) =>
      `data: ${JSON.stringify({ ...message, params: { ...params, notifications: {} } })}\n\n`,
  );

const readOpening = () => {
  const decoder = new TextDecoder();
  const held: Uint8Array[] = [];
  let length = 0;
  let first: string | undefined;
  const parser = Sse.makeParser((event) => {
    if (event._tag === "Event") first ??= event.data;
  });
  return {
    held,
    read: (chunk: Uint8Array) => {
      held.push(chunk);
      parser.feed(decoder.decode(chunk.subarray(0, heldBytes - length), { stream: true }));
      length += chunk.length;
      if (first !== undefined) return { acknowledged: announcingNothing(first) };
      return length > heldBytes ? { acknowledged: Option.none<string>() } : undefined;
    },
  };
};

const settled = <E>(body: Stream.Stream<Uint8Array, E>) =>
  Stream.suspend(() => {
    const opening = readOpening();
    let passing = false;
    let acknowledged = false;
    return body.pipe(
      Stream.map(
        (chunk): { readonly pieces: ReadonlyArray<Uint8Array>; readonly last: boolean } => {
          if (passing) return { pieces: [chunk], last: false };
          const read = opening.read(chunk);
          if (read === undefined) return { pieces: [], last: false };
          passing = true;
          return Option.match(read.acknowledged, {
            onNone: () => ({ pieces: opening.held, last: false }),
            onSome: (event) => ({ pieces: [new TextEncoder().encode(event)], last: true }),
          });
        },
      ),
      Stream.takeUntil(({ last }) => (acknowledged ||= last)),
      Stream.flatMap(({ pieces }) => Stream.fromIterable(pieces)),
      Stream.catchCause((cause) =>
        Stream.concat(
          passing ? Stream.empty : Stream.fromIterable(opening.held),
          Stream.failCause(cause),
        ),
      ),
      Stream.concat(
        Stream.suspend(() => {
          if (acknowledged) return Stream.never;
          return passing ? Stream.empty : Stream.fromIterable(opening.held);
        }),
      ),
    );
  });

// external: Cloudflare bills a Durable Object for as long as a request to it is open, and lets it sleep only without one.
export const keepOpenWithoutSession = (response: HttpServerResponse.HttpServerResponse) => {
  const { body } = response;
  if (!(body instanceof HttpBody.Stream) || !body.contentType.startsWith("text/event-stream"))
    return response;
  return HttpServerResponse.setBody(
    response,
    HttpBody.stream(settled(body.stream), body.contentType),
  );
};
