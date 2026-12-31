import { Clock, Context, Duration, Effect, Exit, Option, Schema } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import type { BlobKey, BlobStorage } from "../contracts/blobs.ts";
import type { ListingRoom, ListingRoomPolicy } from "../contracts/declarations.ts";
import { StorageError } from "../contracts/shared.ts";
import { largeSourceBytes, SourceError, type SourceFiles } from "../contracts/source.ts";
import { makeRoomHold } from "./listing-room.ts";

type Admission = (bytes: number) => Effect.Effect<void, SourceError>;
export const SourceAdmission = Context.Reference<Admission | undefined>(
  "@executor-js/sdk/SourceAdmission",
  { defaultValue: () => undefined },
);

export const admitSource = (bytes: number) =>
  Effect.flatMap(SourceAdmission, (admit) => admit?.(bytes) ?? Effect.void);

type Delivery = (body: Iterator<Uint8Array>) => ReadableStream<Uint8Array>;
const SourceDelivery = Context.Reference<() => Delivery | undefined>(
  "@executor-js/sdk/SourceDelivery",
  {
    defaultValue: () => () => undefined,
  },
);

const sending = (chunks: Iterator<Uint8Array>, release: Effect.Effect<void>, millis: number) => {
  let left: Iterator<Uint8Array> | undefined = chunks;
  let timer: ReturnType<typeof setTimeout>;
  const finish = () => {
    if (left === undefined) return;
    left = undefined;
    clearTimeout(timer);
    return Effect.runPromise(release);
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        timer = setTimeout(() => {
          if (left === undefined) return;
          controller.error(
            new Error("The app source download took too long. Read the source again."),
          );
          void finish();
        }, millis);
      },
      pull(controller) {
        try {
          const chunk = left?.next();
          if (chunk !== undefined && !chunk.done) return controller.enqueue(chunk.value);
          controller.close();
        } catch (cause) {
          controller.error(cause);
        }
        return finish();
      },
      cancel: finish,
    },
    { highWaterMark: 0 },
  );
};

const pieceCharacters = 32 * 1024;

function* jsonParts(value: Schema.Json): Generator<string> {
  if (typeof value === "string" && value.length > pieceCharacters) {
    yield '"';
    for (let at = 0; at < value.length; at += pieceCharacters)
      yield JSON.stringify(value.slice(at, at + pieceCharacters)).slice(1, -1);
    yield '"';
  } else if (Array.isArray(value)) {
    yield "[";
    for (const [index, item] of value.entries()) {
      if (index > 0) yield ",";
      yield* jsonParts(item);
    }
    yield "]";
  } else if (value !== null && typeof value === "object") {
    yield "{";
    let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      if (!first) yield ",";
      first = false;
      yield JSON.stringify(key) + ":";
      yield* jsonParts(item);
    }
    yield "}";
  } else yield JSON.stringify(value);
}

function* sourceChunks(parts: Iterator<string>) {
  const encoder = new TextEncoder();
  let pending = "";
  for (let part = parts.next(); !part.done; part = parts.next()) {
    pending += part.value;
    if (pending.length < pieceCharacters) continue;
    yield encoder.encode(pending);
    pending = "";
  }
  if (pending.length !== 0) yield encoder.encode(pending);
}

export const sourceResponse = <S extends Schema.Codec<unknown, unknown>>(schema: S) => {
  const encode = Schema.encodeEffect(Schema.toCodecJson(schema));
  return (value: S["Type"]): Effect.Effect<S["Type"] | HttpServerResponse.HttpServerResponse> =>
    Effect.gen(function* () {
      const deliver = (yield* SourceDelivery)();
      if (deliver === undefined) return value;
      const encoded = yield* encode(value).pipe(Effect.orDie);
      return HttpServerResponse.raw(deliver(sourceChunks(jsonParts(encoded))), {
        contentType: "application/json",
      });
    });
};

export const withSourceDownload = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  handler.pipe(
    Effect.flatMap((response) =>
      Effect.map(SourceDelivery, (current) => {
        const deliver = current();
        const body = response.body;
        if (
          deliver === undefined ||
          body._tag !== "Uint8Array" ||
          body.body.byteLength < largeSourceBytes
        )
          return response;
        return HttpServerResponse.setBody(
          response,
          HttpBody.raw(deliver([body.body].values()), {
            contentType: body.contentType,
            contentLength: body.body.byteLength,
          }),
        );
      }),
    ),
  );

export const withSourceRoom =
  (room: ListingRoom, policy: ListingRoomPolicy, deliveryMillis = 120_000) =>
  <A, E, R>(handler: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const hold = makeRoomHold();
      const clock = yield* Clock.Clock;
      let taken = false;
      let sendingBody = false;
      const deliver: Delivery = (body) => {
        const stream = sending(
          body,
          Effect.provideService(hold.release, Clock.Clock, clock),
          deliveryMillis,
        );
        sendingBody = true;
        return stream;
      };
      const admission = yield* Effect.cachedWithTTL(
        Effect.gen(function* () {
          const came = yield* room.take({
            policy,
            bytes: policy.largeBytes,
            waitMillis: policy.waitMillis,
            yields: () => false,
            hold,
          });
          yield* Effect.annotateCurrentSpan("executor.source.admitted", came);
          if (!came) return yield* new SourceError({ reason: "busy" });
          taken = true;
        }).pipe(Effect.withSpan("source.room.wait")),
        (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      );
      const admit: Admission = (bytes) => (bytes < largeSourceBytes ? Effect.void : admission);
      return yield* handler.pipe(
        Effect.provideService(SourceAdmission, admit),
        Effect.provideService(SourceDelivery, () => (taken ? deliver : undefined)),
        Effect.onExit((exit) => (Exit.isSuccess(exit) && sendingBody ? Effect.void : hold.release)),
      );
    });

export const admitSourceFiles = (files: SourceFiles) =>
  Effect.flatMap(SourceAdmission, (admit) => {
    if (admit === undefined) return Effect.void;
    let bytes = 0;
    const encoder = new TextEncoder();
    for (const file of files) {
      if ("object" in file) continue;
      if (bytes + file.content.length >= largeSourceBytes) return admit(largeSourceBytes);
      bytes += encoder.encode(file.content).byteLength;
      if (bytes >= largeSourceBytes) return admit(bytes);
    }
    return Effect.void;
  });

export const admitStoredSource = (blobs: BlobStorage, key: BlobKey) =>
  Effect.gen(function* () {
    const admit = yield* SourceAdmission;
    if (admit === undefined) return;
    const object = yield* blobs
      .stream(key, { offset: 0, length: 0 })
      .pipe(Effect.mapError(() => new StorageError()));
    if (Option.isSome(object))
      yield* admit(object.value.size).pipe(
        Effect.mapError(() => new StorageError({ sourceBusy: true })),
      );
  });
