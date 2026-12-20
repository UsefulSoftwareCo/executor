import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

export const pollEvery = "1 minute";

export const Arrival = Schema.Struct({
  mode: Schema.Literals(["webhook", "polling", "waiting", "not linked"]),
  reason: Schema.NullOr(Schema.String),
  webhook_url: Schema.NullOr(Schema.String),
  every: Schema.NullOr(Schema.String),
  last_polled_at: Schema.NullOr(Schema.String),
  last_poll_error: Schema.NullOr(Schema.String),
});
export type Arrival = typeof Arrival.Type;

interface ArrivalRow {
  readonly mode: "webhook" | "polling" | "waiting";
  readonly reason: string | null;
  readonly webhook_url: string | null;
  readonly last_polled_at: number | null;
  readonly last_poll_error: string | null;
}

export const setArrival = (
  ownerId: string,
  mode: "webhook" | "polling" | "waiting",
  reason: string | null,
  webhookUrl: string | null = null,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`
      INSERT INTO arrival (owner_id, mode, reason, webhook_url, changed_at)
      VALUES (${ownerId}, ${mode}, ${reason}, ${webhookUrl}, ${now})
      ON CONFLICT (owner_id) DO UPDATE SET mode = excluded.mode, reason = excluded.reason,
        webhook_url = coalesce(excluded.webhook_url, arrival.webhook_url),
        changed_at = excluded.changed_at`;
  });

export const notePoll = (ownerId: string, error: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`UPDATE arrival SET last_polled_at = ${now}, last_poll_error = ${error} WHERE owner_id = ${ownerId}`;
  });

export const polledMembers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (yield* sql<{
    owner_id: string;
  }>`SELECT owner_id FROM arrival WHERE mode = 'polling'`).map((row) => row.owner_id);
});

export const arrivalOf = (ownerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const row = (yield* sql<ArrivalRow>`
      SELECT mode, reason, webhook_url, last_polled_at, last_poll_error FROM arrival WHERE owner_id = ${ownerId}`)[0];
    if (row === undefined)
      return {
        mode: "not linked",
        reason: null,
        webhook_url: null,
        every: null,
        last_polled_at: null,
        last_poll_error: null,
      } satisfies Arrival;
    return {
      mode: row.mode,
      reason: row.reason,
      webhook_url: row.webhook_url,
      every: row.mode === "polling" ? pollEvery : null,
      last_polled_at:
        row.last_polled_at === null ? null : new Date(row.last_polled_at).toISOString(),
      last_poll_error: row.last_poll_error,
    } satisfies Arrival;
  });
