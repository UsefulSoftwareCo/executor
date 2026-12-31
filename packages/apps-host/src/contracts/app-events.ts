import { Effect, Schema } from "effect";

/** One event an app emitted, exactly as its runtime hands it to the host at settle and wake. */
export const EmittedAppEvent = Schema.Struct({
  seq: Schema.Number,
  name: Schema.String,
  id: Schema.String,
  occurredAt: Schema.Number,
  data: Schema.Unknown,
  /** Who the event is for, as `EmittedEvent.member` in `apps`' contract says: a user id, or `null` for anyone who may use the app. */
  member: Schema.NullOr(Schema.String),
  build: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The member's account the event came from, as `EmittedEvent.account` in `apps`' contract says. */
  account: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type EmittedAppEvent = typeof EmittedAppEvent.Type;

/** The batch the app host sends on `CapabilityPaths.appEvents`. */
export const AppEventsCall = Schema.Struct({ events: Schema.Array(EmittedAppEvent) });

/** Events Executor will never record (an undeclared name, data too large, a named member who may not use the app), by `seq` and why. */
export interface AppEventsRecorded {
  readonly refused: ReadonlyArray<{ readonly seq: number; readonly reason: string }>;
}

/**
 * Executor's sink for an app's events, which Executor's records provide (`recordAppEvents` in
 * `node/events-sink.ts`). It records the batch in `executor_events`, deduplicated on app, name
 * and id, delivers each event to the member its `member` names, or to anyone who may use the app
 * when it names none (`EmittedEvent.member` in `apps`' contract), and names the events it will
 * never record. Its only failure is that Executor could not store the batch now: the app host
 * then acknowledges nothing, and the app sends the same events again.
 */
export type RecordAppEvents = (
  app: string,
  events: ReadonlyArray<EmittedAppEvent>,
) => Effect.Effect<
  AppEventsRecorded,
  { readonly _tag: "AppEventsNotRecorded"; readonly message: string }
>;
