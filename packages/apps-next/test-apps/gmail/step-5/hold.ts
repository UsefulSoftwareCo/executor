import { Accounts } from "apps";
import { Clock, Config, Duration, Effect, Exit, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Activity, DurableClock, Workflow } from "effect/workflow";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import "./settings.ts";

export const SendFailed = Schema.Union([
  Accounts.NotLinked,
  Accounts.NeedsReconnection,
  Accounts.AccountUnavailable,
  Gmail.GmailFailed,
]);

export const heldMessageId = (holdId: string) => `${holdId}@held.gmail.executor.app`;

const KEPT_AFTER_FINISHED = Duration.days(90);

export const HeldSend = Workflow.make("HeldSend", {
  payload: {
    nonce: Schema.String,
    userId: Schema.String,
    to: Schema.String,
    subject: Schema.String,
    body: Schema.String,
    holdMillis: Schema.Finite,
  },
  success: Schema.Struct({ id: Schema.String }),
  error: SendFailed,
  idempotencyKey: ({ nonce }) => nonce,
});

export const HoldState = Schema.Literals(["held", "cancelling", "sent", "cancelled", "failed"]);

export const Held = Schema.Struct({
  holdId: Schema.String,
  to: Schema.String,
  subject: Schema.String,
  sendsAt: Schema.Finite,
  state: HoldState,
  sentId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type Held = typeof Held.Type;

const Outcome = Schema.Struct({
  state: Schema.Literals(["sent", "cancelled", "failed"]),
  sentId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  finishedAt: Schema.Finite,
});
type Outcome = typeof Outcome.Type;

const Remembered = Schema.Struct({
  holdId: Schema.String,
  userId: Schema.String,
  to: Schema.String,
  subject: Schema.String,
  sendsAt: Schema.Finite,
  cancelRequested: Schema.Boolean,
  outcome: Schema.optionalKey(Outcome),
});
type Remembered = typeof Remembered.Type;
const RememberedJson = Schema.fromJsonString(Remembered);

const key = (userId: string, holdId: string) => `held:${userId}:${holdId}`;

const keep = (found: Remembered) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    yield* store
      .set(key(found.userId, found.holdId), Schema.encodeSync(RememberedJson)(found))
      .pipe(Effect.orDie);
  });

const remembered = (userId: string, holdId: string) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const text = yield* store.get(key(userId, holdId)).pipe(Effect.orDie);
    return text === undefined
      ? Option.none<Remembered>()
      : Option.some(Schema.decodeSync(RememberedJson)(text));
  });

const finish = (
  userId: string,
  holdId: string,
  outcome: Omit<Outcome, "finishedAt">,
  replaces: "nothing" | "a cancel" = "nothing",
) =>
  Effect.gen(function* () {
    const found = yield* remembered(userId, holdId);
    if (Option.isNone(found)) return;
    const before = found.value.outcome;
    if (before !== undefined && !(replaces === "a cancel" && before.state === "cancelled")) return;
    const finishedAt = yield* Clock.currentTimeMillis;
    yield* keep({ ...found.value, outcome: { ...outcome, finishedAt } });
  });

export const HeldSendLive = HeldSend.toLayer((mail, holdId) =>
  Effect.gen(function* () {
    yield* DurableClock.sleep({ name: "hold", duration: Duration.millis(mail.holdMillis) });
    const sent = yield* Activity.make({
      name: "send",
      success: Schema.Struct({ id: Schema.String }),
      error: SendFailed,
      execute: Effect.gen(function* () {
        const account = yield* accounts.user.gmail.of(mail.userId);
        const messageId = heldMessageId(holdId);
        const [earlier] = yield* Gmail.search(account, `rfc822msgid:${messageId}`, 1);
        if (earlier !== undefined) return { id: earlier.id };
        const sent = yield* Gmail.send(account, {
          to: mail.to,
          subject: mail.subject,
          body: mail.body,
          messageId,
        });
        return { id: sent.id };
      }),
    });
    yield* finish(mail.userId, holdId, { state: "sent", sentId: sent.id, error: null }, "a cancel");
    return sent;
  }).pipe(
    Effect.tapError((error) =>
      finish(
        mail.userId,
        holdId,
        { state: "failed", sentId: null, error: String(error) },
        "a cancel",
      ),
    ),
  ),
);

export const hold = (userId: string, mail: Gmail.Outgoing) =>
  Effect.gen(function* () {
    const holdFor = yield* Config.Duration("SEND_HOLD").pipe(
      Config.withDefault(Duration.minutes(5)),
      Effect.orDie,
    );
    const now = yield* Clock.currentTimeMillis;
    const holdId = yield* HeldSend.execute(
      {
        nonce: crypto.randomUUID(),
        userId,
        ...mail,
        holdMillis: Duration.toMillis(holdFor),
      },
      { discard: true },
    );
    const kept = {
      holdId,
      userId,
      to: mail.to,
      subject: mail.subject,
      sendsAt: now + Duration.toMillis(holdFor),
      cancelRequested: false,
    };
    yield* keep(kept);
    return kept;
  });

const shown = (
  found: Remembered,
  state: Held["state"],
  sentId: string | null,
  error: string | null,
): Held => ({
  holdId: found.holdId,
  to: found.to,
  subject: found.subject,
  sendsAt: found.sendsAt,
  state,
  sentId,
  error,
});

const stateOf = (found: Remembered) =>
  Effect.gen(function* () {
    if (found.outcome !== undefined)
      return shown(found, found.outcome.state, found.outcome.sentId, found.outcome.error);
    const result = yield* HeldSend.poll(found.holdId);
    if (Option.isNone(result) && !found.cancelRequested) return shown(found, "held", null, null);
    const ended = Option.getOrUndefined(result);
    if (ended?._tag === "Suspended")
      return shown(found, found.cancelRequested ? "cancelling" : "held", null, null);
    const exit = ended === undefined ? Exit.interrupt() : ended.exit;
    const outcome: Omit<Outcome, "finishedAt"> = Exit.isSuccess(exit)
      ? { state: "sent", sentId: exit.value.id, error: null }
      : Exit.hasInterrupts(exit)
        ? { state: "cancelled", sentId: null, error: null }
        : { state: "failed", sentId: null, error: String(exit.cause) };
    yield* finish(found.userId, found.holdId, outcome);
    return shown(found, outcome.state, outcome.sentId, outcome.error);
  });

export class NoSuchHold extends Schema.TaggedError<NoSuchHold>()("NoSuchHold", {
  message: Schema.String,
}) {}

const noSuchHold = (holdId: string) =>
  new NoSuchHold({ message: `You have no held email with id ${holdId}` });

export const status = (userId: string, holdId: string) =>
  Effect.flatMap(remembered(userId, holdId), (found) =>
    Option.isNone(found) ? Effect.fail(noSuchHold(holdId)) : stateOf(found.value),
  );

export const cancel = (userId: string, holdId: string) =>
  Effect.gen(function* () {
    const found = yield* remembered(userId, holdId);
    if (Option.isNone(found)) return yield* Effect.fail(noSuchHold(holdId));
    const now = yield* stateOf(found.value);
    if (now.state !== "held") return now;
    const cancelling = { ...found.value, cancelRequested: true };
    yield* keep(cancelling);
    yield* HeldSend.interrupt(holdId);
    return yield* stateOf(cancelling);
  });

export const list = (userId: string) =>
  Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const now = yield* Clock.currentTimeMillis;
    const prefix = `held:${userId}:`;
    const keys = yield* store.keys.pipe(Effect.orDie);
    const mine = keys.filter((name) => name.startsWith(prefix));
    const rows = yield* Effect.forEach(mine, (name) =>
      Effect.gen(function* () {
        const text = yield* store.get(name).pipe(Effect.orDie);
        if (text === undefined) return Option.none<Held>();
        const found = Schema.decodeSync(RememberedJson)(text);
        if (
          found.outcome !== undefined &&
          now - found.outcome.finishedAt > Duration.toMillis(KEPT_AFTER_FINISHED)
        ) {
          yield* store.remove(name).pipe(Effect.orDie);
          return Option.none<Held>();
        }
        return Option.some(yield* stateOf(found));
      }),
    );
    return rows.flatMap(Option.toArray);
  });
