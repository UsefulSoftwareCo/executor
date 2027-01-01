import { Effect, Option, Random, Schema } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import { ToolCallLogBusy, toolCallTurns } from "../contracts/tool-call-log.ts";

export type TurnLimits = {
  readonly [Limit in Exclude<keyof typeof toolCallTurns, "reason">]: number;
};

const Taken = Schema.Tuple([Schema.Struct({ taken: Schema.Boolean })]);

const takeTurn = (sql: SqlClient.SqlClient, organization: string, atOnce: number) => {
  const places = Array.from({ length: atOnce }, (_, place) => {
    const name = `tool-call-log:${place}`;
    return sql`when pg_try_advisory_xact_lock(
      hashtext(${name}::text), hashtext(${organization}::text)) then true`;
  });
  return sql`select case ${sql.join(" ", false)(places)} else false end as taken`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Taken)),
    Effect.map(([{ taken }]) => taken),
  );
};

// external: Postgres frees a transaction's advisory lock however the transaction ends, also when its
// client is gone. A reader that finds none free ends its transaction, so it waits without a connection.
export const inTurn = <A, E, R>(
  sql: SqlClient.SqlClient,
  organization: string,
  begin: Effect.Effect<unknown, SqlError.SqlError>,
  read: Effect.Effect<A, E, R>,
  limits: TurnLimits = toolCallTurns,
) =>
  Effect.gen(function* () {
    const reading = { started: false };
    const attempt = sql.withTransaction(
      begin.pipe(
        Effect.andThen(takeTurn(sql, organization, limits.atOnce)),
        Effect.flatMap((taken) => {
          reading.started = taken;
          return taken ? Effect.asSome(read) : Effect.succeedNone;
        }),
      ),
    );
    const answered = Effect.gen(function* () {
      for (;;) {
        const answer = yield* attempt;
        if (Option.isSome(answer)) return answer.value;
        yield* Effect.sleep(limits.retryMs * (0.5 + (yield* Random.next)));
      }
    });
    const overdue = Effect.sleep(limits.waitMs).pipe(
      Effect.andThen(
        Effect.suspend(() => (reading.started ? Effect.never : Effect.fail(new ToolCallLogBusy()))),
      ),
    );
    return yield* Effect.raceFirst(answered, overdue);
  });
