import { Clock, Effect } from "effect";
import type {
  DeliveryToSave,
  ReplayOutcome,
  WebhookOverflowLimits,
} from "../contracts/webhook-overflow.ts";
import type { SavedDelivery, webhookOverflowStore } from "./webhook-overflow-store.ts";

interface Alarm {
  readonly get: Effect.Effect<number | null>;
  readonly set: (at: number) => Effect.Effect<void>;
}

const heldAlarmMs = 5_000;

export const webhookOverflowObject = (
  store: ReturnType<typeof webhookOverflowStore>,
  alarm: Alarm,
  host: {
    readonly send: (delivery: DeliveryToSave) => Effect.Effect<ReplayOutcome>;
    readonly erase: Effect.Effect<void>;
  },
  limits: WebhookOverflowLimits,
) => {
  let replaying = false;
  const wake = (now: number) =>
    Effect.gen(function* () {
      if (replaying) return;
      const due = Math.max(now, store.pace().resume_at);
      const pending = yield* alarm.get;
      if (pending === null || pending > due || pending < now - heldAlarmMs) yield* alarm.set(due);
    });
  const replay = (delivery: SavedDelivery) =>
    Effect.gen(function* () {
      const outcome = yield* host.send(delivery).pipe(
        Effect.timeoutOrElse({
          duration: limits.replayMs,
          orElse: () => Effect.succeed<ReplayOutcome>({ kind: "unclear" }),
        }),
        Effect.catchCause(() => Effect.succeed<ReplayOutcome>({ kind: "unclear" })),
      );
      const now = yield* Clock.currentTimeMillis;
      if (outcome.kind === "refused") store.keep(delivery.seq);
      else if (outcome.kind === "unclear") store.end(delivery.seq, "unclear", now);
      else store.end(delivery.seq, outcome.status < 400 ? "handled" : "failed", now);
      return outcome.kind;
    });
  const round = Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    store.dropInterrupted(started);
    store.dropExpired(started);
    let refused = false;
    let lastSentAt = started;
    yield* Effect.forEach(
      store.next(limits.perSecond),
      (seq) =>
        Effect.gen(function* () {
          if (refused) return;
          const now = yield* Clock.currentTimeMillis;
          const delivery = store.claim(seq, now);
          if (delivery === undefined) return;
          lastSentAt = now;
          if ((yield* replay(delivery)) === "refused") refused = true;
        }),
      { concurrency: limits.atOnce, discard: true },
    );
    const now = yield* Clock.currentTimeMillis;
    const { refusals } = store.pace();
    if (refused) {
      const wait = limits.backOffMs[Math.min(refusals, limits.backOffMs.length - 1)] ?? 0;
      store.setPace(refusals + 1, now + wait);
      return now + wait;
    }
    const next = lastSentAt + 1_000;
    store.setPace(0, next);
    return store.isEmpty() ? now + limits.countsMs : Math.max(now, next);
  });
  return {
    waiting: (subscription: string, id: string) =>
      Effect.map(Clock.currentTimeMillis, (now) => store.waiting(subscription, id, now)),
    save: (delivery: DeliveryToSave) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        store.prepare();
        store.dropExpired(now);
        const outcome = store.save(delivery, now);
        yield* wake(now);
        return outcome;
      }),
    alarm: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      store.prepare();
      if (store.report(now).length === 0) {
        yield* host.erase;
        return store.forget();
      }
      replaying = true;
      yield* round.pipe(
        Effect.flatMap(alarm.set),
        Effect.ensuring(
          Effect.sync(() => {
            replaying = false;
          }),
        ),
      );
      if (!store.isEmpty()) yield* wake(yield* Clock.currentTimeMillis);
    }),
    report: Effect.map(Clock.currentTimeMillis, (now) => store.report(now)),
  };
};

export const replayOutcome = (status: number, outcome: string | null): ReplayOutcome =>
  outcome === "refused" || (outcome === null && status === 404)
    ? { kind: "refused" }
    : outcome === "ran"
      ? { kind: "answered", status }
      : { kind: "unclear" };
