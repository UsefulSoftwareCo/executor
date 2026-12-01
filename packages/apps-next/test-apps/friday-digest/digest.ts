import { Session } from "apps";
import { Clock, DateTime, Duration, Effect, Layer, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { postAt } from "./config.ts";
import { retrying } from "./durable.ts";
import { Shipped, shippedSince } from "./github.ts";
import { ModelLive, summarise } from "./model.ts";
import { post } from "./slack.ts";
import { zoneOf } from "./zones.ts";

export class DigestFailed extends Schema.TaggedError<DigestFailed>()("DigestFailed", {
  step: Schema.String,
  message: Schema.String,
}) {}

const failed = (step: string) => (cause: { readonly message: string }) =>
  new DigestFailed({ step, message: cause.message });

export const Digest = Workflow.make("Digest", {
  payload: { userId: Schema.String, slot: Schema.String },
  success: Schema.String,
  error: DigestFailed,
  idempotencyKey: ({ userId, slot }) => `${userId}:${slot}`,
}).annotate(Session.RunsFor, "userId");

const PostTime = Schema.Struct({ zone: Schema.String, day: Schema.String, wait: Schema.Finite });

const nextPostTime = (userId: string) =>
  Effect.gen(function* () {
    const zone = yield* zoneOf(userId);
    const now = DateTime.makeZonedUnsafe(yield* Clock.currentTimeMillis, { timeZone: zone });
    const today = DateTime.setParts(now, { ...(yield* postAt), millisecond: 0 });
    const at = DateTime.isGreaterThan(today, now) ? today : DateTime.add(today, { days: 1 });
    return {
      zone,
      day: DateTime.formatIsoDate(at),
      wait: DateTime.toEpochMillis(at) - DateTime.toEpochMillis(now),
    };
  });

export const DigestLive = Digest.toLayer(({ userId, slot }) =>
  Effect.gen(function* () {
    const since = DateTime.formatIso(DateTime.subtract(DateTime.makeUnsafe(slot), { days: 7 }));
    const shipped = yield* retrying(
      Activity.make({
        name: "gather",
        success: Schema.Array(Shipped),
        error: DigestFailed,
        execute: shippedSince(userId, since).pipe(Effect.mapError(failed("gather"))),
      }),
      { name: "gather", times: 2, pause: "10 seconds" },
    );
    const summary = yield* retrying(
      Activity.make({
        name: "summarise",
        success: Schema.String,
        error: DigestFailed,
        execute: summarise(shipped).pipe(Effect.mapError(failed("summarise"))),
      }),
      { name: "summarise", times: 2, pause: "10 seconds" },
    );
    const when = yield* Activity.make({
      name: "post-time",
      success: PostTime,
      error: DigestFailed,
      execute: nextPostTime(userId).pipe(Effect.mapError(failed("post-time"))),
    });
    yield* DurableClock.sleep({ name: "until-post", duration: Duration.millis(when.wait) });
    const text = `Shipped by <@${userId}> (week to ${when.day}, ${when.zone}): ${summary}\n${shipped
      .map((item) => `• ${item.title} ${item.url}`)
      .join("\n")}`;
    yield* retrying(
      Activity.make({
        name: "post",
        error: DigestFailed,
        execute: post(text).pipe(Effect.mapError(failed("post"))),
      }),
      { name: "post", times: 2, pause: "10 seconds" },
    );
    return text;
  }),
).pipe(Layer.provide(ModelLive));
