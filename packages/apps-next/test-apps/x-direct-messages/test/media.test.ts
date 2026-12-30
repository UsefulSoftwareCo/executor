import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { Base64 } from "effect/encoding";
import { bytesOf } from "./x-fake.ts";

const fnv1aOf = (bytes: Uint8Array) => {
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return hash.toString(16).padStart(8, "0");
};
import { friend, me, setup } from "./fixture.ts";

const mediaReads = "/2/dm_conversations/media/";

const withAttachments = Effect.gen(function* () {
  const { x, dms } = yield* setup();
  const photo = bytesOf(10_000, 1);
  const video = bytesOf(8 * 1024 * 1024 + 123, 2);
  const event = x.addMessage({
    from: friend.id,
    to: me.id,
    text: "two attachments",
    createdAt: "2026-11-02T10:00:00.000Z",
    media: [
      { contentType: "image/jpeg", bytes: photo },
      { contentType: "video/mp4", bytes: video },
    ],
  });
  return { x, dms, photo, video, keys: event.mediaKeys };
});

it.effect("attachments are downloaded once, in the background, and kept as files", () =>
  Effect.gen(function* () {
    const { x, dms, photo, video, keys } = yield* withAttachments;
    yield* dms.callTool("list_conversations", {}, { as: "u1" });
    yield* dms.settle;
    expect(x.reads(mediaReads)).toBe(2);
    const thread = yield* dms.callTool(
      "read_conversation",
      { conversation_id: "1001-2002", limit: 1 },
      { as: "u1" },
    );
    expect(thread.structured).toMatchObject([
      {
        text: "two attachments",
        attachments: [
          {
            media_key: keys[0],
            type: "photo",
            stored: true,
            size: photo.length,
            content_type: "application/octet-stream",
            fnv1a: fnv1aOf(photo),
          },
          {
            media_key: keys[1],
            type: "video",
            stored: true,
            size: video.length,
            content_type: "video/mp4",
            fnv1a: fnv1aOf(video),
          },
        ],
      },
    ]);
    for (const [index, bytes] of [photo, video].entries()) {
      const response = yield* dms.fetch(`/attachments/${keys[index]}`, { as: "u1" });
      expect(response.status).toBe(200);
      const body = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));
      expect(body.length).toBe(bytes.length);
      expect(Buffer.compare(body, bytes)).toBe(0);
    }
    const small = yield* dms.callTool("get_attachment", { media_key: keys[0] }, { as: "u1" });
    expect(small.structured).toMatchObject({ base64: Base64.encode(photo) });
    const large = yield* dms.callTool("get_attachment", { media_key: keys[1] }, { as: "u1" });
    expect(large.structured).toMatchObject({
      attachment: { size: video.length, path: `/attachments/${encodeURIComponent(keys[1]!)}` },
      base64: null,
    });
    expect(x.reads(mediaReads)).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect("another member cannot read someone else's attachment", () =>
  Effect.gen(function* () {
    const { x, dms, keys } = yield* withAttachments;
    yield* dms.callTool("list_conversations", {}, { as: "u1" });
    yield* dms.settle;
    expect((yield* dms.fetch(`/attachments/${keys[0]}`, { as: "u2" })).status).toBe(404);
    expect((yield* dms.fetch(`/attachments/${keys[0]}`)).status).toBe(401);
    expect(x.reads(mediaReads)).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect(
  "the app records the bytes it has handed on to the file while X is still sending, and the whole once X has finished",
  () =>
    Effect.gen(function* () {
      const { x, dms } = yield* setup();
      const held = bytesOf(24 * 1024 * 1024, 3);
      const key = x.addMessage({
        from: friend.id,
        to: me.id,
        text: "a held video",
        createdAt: "2026-11-02T11:00:00.000Z",
        media: [{ contentType: "video/mp4", bytes: held }],
      }).mediaKeys[0]!;
      const release = x.holdMediaAfter(10 * 1024 * 1024);
      const received = Effect.flatMap(
        dms.callTool(
          "read_conversation",
          { conversation_id: "1001-2002", limit: 50 },
          { as: "u1" },
        ),
        (thread) => {
          const found = (
            thread.structured as ReadonlyArray<{
              readonly attachments: ReadonlyArray<{
                readonly media_key: string;
                readonly received: number | null;
              }>;
            }>
          )
            .flatMap((message) => message.attachments)
            .find((attachment) => attachment.media_key === key);
          return found === undefined
            ? Effect.die(new Error(`attachment ${key} is not in the app's copy`))
            : Effect.succeed(found.received);
        },
      );
      yield* dms.callTool("list_conversations", {}, { as: "u1" });
      const settling = yield* Effect.forkChild(dms.settle);
      const pause = Effect.promise(() => new Promise<void>((resume) => setTimeout(resume, 10)));
      const midway = yield* Effect.flatMap(received, (bytes) =>
        bytes !== null && bytes > 0 ? Effect.succeed(bytes) : Effect.fail("nothing handed on yet"),
      ).pipe(
        Effect.tapError(() => pause),
        Effect.retry({ times: 500 }),
      );
      expect(x.reads(mediaReads)).toBe(1);
      expect(midway).toBeGreaterThan(0);
      expect(midway).toBeLessThan(held.length);
      release();
      yield* Fiber.join(settling);
      expect(yield* received).toBe(held.length);
    }).pipe(Effect.scoped),
);
