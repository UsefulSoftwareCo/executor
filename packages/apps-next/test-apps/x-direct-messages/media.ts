import { Session } from "apps";
import { Clock, Effect, FileSystem, Schema, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Activity, Workflow } from "effect/workflow";
import { accounts } from "./accounts.ts";
import { markStored, mediaFile, mediaRow, noteReceived } from "./cache.ts";
import { downloadMedia } from "./x-api.ts";

export class MediaMissing extends Schema.TaggedError<MediaMissing>()("MediaMissing", {
  media_key: Schema.String,
  message: Schema.String,
}) {}

const progressStep = 4 * 1024 * 1024;

const fnv1a = (hash: number, chunk: Uint8Array) => {
  let next = hash;
  for (const byte of chunk) next = Math.imul(next ^ byte, 16777619) >>> 0;
  return next;
};

export const storeMedia = (ownerId: string, mediaKey: string) =>
  Effect.gen(function* () {
    const row = yield* mediaRow(ownerId, mediaKey);
    if (row === undefined || row.source_url === null)
      return yield* new MediaMissing({ media_key: mediaKey, message: `No attachment ${mediaKey}` });
    if (row.stored_at !== null) return row;
    const account = yield* accounts.user.x.of(ownerId);
    const response = yield* downloadMedia(account, row.source_url);
    const fs = yield* FileSystem.FileSystem;
    const file = mediaFile(ownerId, mediaKey);
    yield* fs.makeDirectory(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    yield* noteReceived(ownerId, mediaKey, 0);
    let handed = 0;
    let noted = 0;
    const counted = response.stream.pipe(
      Stream.tap((chunk) => {
        handed += chunk.length;
        if (handed - noted < progressStep) return Effect.void;
        noted = handed;
        return noteReceived(ownerId, mediaKey, handed);
      }),
    );
    yield* Stream.run(counted, fs.sink(file));
    const info = yield* fs.stat(file);
    const readBack = yield* Stream.runFold(fs.stream(file), () => 2166136261, fnv1a);
    yield* markStored(ownerId, mediaKey, {
      contentType: response.headers["content-type"] ?? "application/octet-stream",
      size: Number(info.size),
      fnv1a: readBack.toString(16).padStart(8, "0"),
      at: yield* Clock.currentTimeMillis,
    });
    return (yield* mediaRow(ownerId, mediaKey))!;
  });

export const FetchMedia = Workflow.make("FetchMedia", {
  payload: { ownerId: Schema.String, mediaKey: Schema.String },
  idempotencyKey: ({ ownerId, mediaKey }) => `${ownerId}:${mediaKey}`,
});

export const FetchMediaLive = FetchMedia.toLayer(({ ownerId, mediaKey }) =>
  Activity.make({
    name: "store",
    execute: storeMedia(ownerId, mediaKey).pipe(Effect.asVoid, Effect.orDie),
  }).pipe(Activity.retry({ times: 3 })),
);

export const AttachmentRoute = HttpRouter.add(
  "GET",
  "/attachments/:mediaKey",
  Effect.gen(function* () {
    const { user } = yield* Session.current;
    const { mediaKey } = yield* HttpRouter.params;
    const row = yield* storeMedia(user.id, mediaKey ?? "");
    return yield* HttpServerResponse.file(mediaFile(user.id, row.media_key), {
      contentType: row.content_type ?? "application/octet-stream",
    });
  }).pipe(
    Effect.catchTag("NoSession", () =>
      Effect.succeed(HttpServerResponse.text("sign in", { status: 401 })),
    ),
    Effect.catchTag("MediaMissing", () =>
      Effect.succeed(HttpServerResponse.text("not found", { status: 404 })),
    ),
    Effect.orDie,
  ),
);
