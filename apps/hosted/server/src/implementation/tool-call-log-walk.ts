import { ToolCallId } from "@executor-js/sdk/tool-call-log";
import { Clock, Effect, Schema } from "effect";
import { type SqlClient, SqlError, type Statement } from "effect/sql";
import { toolCallWalk } from "../contracts/tool-call-log.ts";
import {
  type CallAfter,
  type CallFilters,
  type CallMatch,
  callMatching,
  callScope,
  type CallScope,
} from "./tool-call-log-matching.ts";

export interface CallSearchInput {
  readonly scope: CallScope;
  readonly now: string;
  readonly match: CallMatch;
  readonly after: CallAfter | undefined;
  readonly limit: number;
}

export interface FoundCalls {
  readonly ids: ReadonlyArray<ToolCallId>;
  readonly next: CallAfter | undefined;
  readonly searchedTo: string | undefined;
}

export type WalkLimits = {
  readonly [Limit in Exclude<keyof typeof toolCallWalk, "reason">]: number;
};

const Found = Schema.Array(Schema.Struct({ id: ToolCallId, at: Schema.String }));
const Reached = Schema.Array(Schema.Struct({ at: Schema.String }));

const exactTime = (sql: Statement.Constructor) =>
  sql`to_char(c.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const steppedOver = "";
export const isWalking = (after: CallAfter | undefined) => after?.id === steppedOver;

const mostSelective = (
  sql: Statement.Constructor,
  filters: CallFilters,
): ReadonlyArray<Statement.Fragment> => {
  const columns = [
    [sql`c.run_id`, filters.run],
    [sql`c.session_id`, filters.session],
    [sql`c.connection_id`, filters.connection],
    [sql`c.app_id`, filters.app],
    [sql`c.source_id`, filters.agent],
    [sql`c.user_id`, filters.member],
  ] as const;
  const [first] = columns.flatMap(([column, value]) =>
    value === undefined ? [] : [sql`${column} = ${value}`],
  );
  return first === undefined ? [] : [first];
};

const matches = (
  sql: SqlClient.SqlClient,
  input: CallSearchInput,
  after: CallAfter | undefined,
  from: string | undefined,
  limit: number,
) =>
  sql`select c.id, ${exactTime(sql)} as at from hosted_tool_calls c
    where ${callMatching(sql, { scope: input.scope, now: input.now, match: input.match, after })}
      ${from === undefined ? sql`` : sql`and c.started_at >= ${from}::timestamptz`}
    order by c.started_at desc, c.id desc limit ${limit}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Found)),
  );

const stopAfter = (sql: SqlClient.SqlClient, ms: number) =>
  sql`set local statement_timeout = ${sql.literal(String(Math.ceil(ms)))}`;

const unlessSlow = <A, E, R>(
  sql: SqlClient.SqlClient,
  ms: number,
  limits: WalkLimits,
  read: Effect.Effect<A, E, R>,
): Effect.Effect<A | undefined, E | SqlError.SqlError, R> =>
  sql
    .withTransaction(
      stopAfter(sql, ms).pipe(
        Effect.andThen(read),
        Effect.tap(() => stopAfter(sql, limits.statementMs)),
      ),
    )
    .pipe(
      Effect.catchIf(
        (error) =>
          SqlError.isSqlError(error) && Schema.is(SqlError.StatementTimeoutError)(error.reason),
        () => Effect.succeed(undefined),
      ),
    );

const paged = (
  rows: typeof Found.Type,
  limit: number,
): Pick<FoundCalls, "ids" | "next"> & { readonly full: boolean } => {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const full = rows.length > limit;
  return {
    ids: page.map(({ id }) => id),
    next: full && last !== undefined ? { startedAt: last.at, id: last.id } : undefined,
    full,
  };
};

const step = (
  sql: SqlClient.SqlClient,
  input: CallSearchInput,
  after: CallAfter | undefined,
  calls: number,
  wanted: number,
) =>
  Effect.gen(function* () {
    const filters = "filters" in input.match ? input.match.filters : undefined;
    const [reached] = yield* sql`select ${exactTime(sql)} as at from hosted_tool_calls c
      where ${sql.and([
        callScope(sql, input.scope),
        ...(filters === undefined
          ? []
          : [sql`c.started_at >= ${filters.since}::timestamptz`, ...mostSelective(sql, filters)]),
        ...(after === undefined
          ? []
          : [sql`(c.started_at, c.id) < (${after.startedAt}::timestamptz, ${after.id})`]),
      ])}
      order by c.started_at desc offset ${calls - 1} limit 1`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Reached)),
    );
    return { reached, rows: yield* matches(sql, input, after, reached?.at, wanted) };
  });

const walk = (sql: SqlClient.SqlClient, input: CallSearchInput, limits: WalkLimits) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const found: Array<(typeof Found.Type)[number]> = [];
    let reachedTo: string | undefined;
    let calls = limits.firstCalls;
    for (;;) {
      const after =
        reachedTo === undefined ? input.after : { startedAt: reachedTo, id: steppedOver };
      const stepStarted = yield* Clock.currentTimeMillis;
      const taken = yield* calls <= limits.fewestCalls
        ? step(sql, input, after, calls, input.limit + 1 - found.length)
        : unlessSlow(
            sql,
            limits.stepLimitMs,
            limits,
            step(sql, input, after, calls, input.limit + 1 - found.length),
          );
      const now = yield* Clock.currentTimeMillis;
      if (taken !== undefined) {
        found.push(...taken.rows);
        const page = paged(found, input.limit);
        if (page.full || taken.reached === undefined)
          return { ids: page.ids, next: page.next, searchedTo: undefined } satisfies FoundCalls;
        reachedTo = taken.reached.at;
      }
      if (reachedTo !== undefined && now - started >= limits.budgetMs)
        return {
          ids: found.map(({ id }) => id),
          next: { startedAt: reachedTo, id: steppedOver },
          searchedTo: reachedTo,
        } satisfies FoundCalls;
      const perCall = Math.max(1, now - stepStarted) / calls;
      calls =
        taken === undefined
          ? Math.max(limits.fewestCalls, Math.floor(calls / 8))
          : Math.min(
              limits.mostCalls,
              calls * 4,
              Math.max(limits.fewestCalls, Math.floor(limits.stepMs / perCall)),
            );
    }
  });

export const findCalls = (
  sql: SqlClient.SqlClient,
  input: CallSearchInput,
  limits: WalkLimits = toolCallWalk,
) =>
  Effect.gen(function* () {
    if (limits.wholeMs > 0 && !isWalking(input.after)) {
      const rows = yield* unlessSlow(
        sql,
        limits.wholeMs,
        limits,
        matches(sql, input, input.after, undefined, input.limit + 1),
      );
      if (rows !== undefined) {
        const { ids, next } = paged(rows, input.limit);
        return { ids, next, searchedTo: undefined, walked: false };
      }
    }
    return { ...(yield* walk(sql, input, limits)), walked: true };
  });
