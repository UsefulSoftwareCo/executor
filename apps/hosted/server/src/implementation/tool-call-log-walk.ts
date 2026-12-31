import { ToolCallId } from "@executor-js/sdk/tool-call-log";
import { Clock, Context, Effect, Schema } from "effect";
import { type SqlClient, SqlError, type Statement } from "effect/sql";
import { toolCallWalk } from "../contracts/tool-call-log.ts";
import {
  type CallAfter,
  type CallFilters,
  type CallMatch,
  callMatching,
  callScope,
  type CallScope,
  matchingCalls,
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

export interface StepLimits extends WalkLimits {
  readonly wholeCost: number;
  readonly countMs: number;
  readonly pauseMs: number;
}

// external: PGlite runs on the server's only thread, holds every other statement back while a
// transaction is open, and never stops a statement at its statement_timeout. A host on PGlite sets
// this, so that each step is a transaction of its own and other requests run between them.
export const ToolCallLogSteps = Context.Reference<StepLimits | undefined>(
  "hosted/ToolCallLogSteps",
  { defaultValue: () => undefined },
);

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

const newest = (sql: SqlClient.SqlClient, input: CallSearchInput) =>
  sql`select c.id, ${exactTime(sql)} as at from hosted_tool_calls c
    where ${callMatching(sql, input)}
    order by c.started_at desc, c.id desc limit ${input.limit + 1}`;

// external: with a limit Postgres expects to find the newest matches after passing over few others.
// Where they are all older than the range it reads the whole range instead. Materialized, the
// matches are read without the limit, so the expected cost is the cost of reading every one.
const newestOfAll = (sql: SqlClient.SqlClient, input: CallSearchInput) =>
  sql`with matching as materialized (
      select c.id, c.started_at from hosted_tool_calls c where ${callMatching(sql, input)})
    select c.id, ${exactTime(sql)} as at from matching c
    order by c.started_at desc, c.id desc limit ${input.limit + 1}`;

const Plan = Schema.NonEmptyArray(
  Schema.Struct({
    "QUERY PLAN": Schema.NonEmptyArray(
      Schema.Struct({ Plan: Schema.Struct({ "Total Cost": Schema.Number }) }),
    ),
  }),
);

// external: Postgres cannot know how many calls a search text finds, so its cost says nothing.
const expectedCheap = (
  sql: SqlClient.SqlClient,
  match: CallMatch,
  read: Statement.Fragment,
  wholeCost: number,
) =>
  "filters" in match && match.search !== undefined
    ? Effect.succeed(false)
    : sql`explain (format json) ${read}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Plan)),
        Effect.map(([row]) => row["QUERY PLAN"][0].Plan["Total Cost"] <= wholeCost),
      );

const checkEvery = (
  sql: SqlClient.SqlClient,
  input: CallSearchInput,
  startedFrom: string | undefined,
  limit: number,
) =>
  sql`select c.id, ${exactTime(sql)} as at from ${matchingCalls(sql, input, startedFrom)} c
    order by c.started_at desc, c.id desc limit ${limit}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Found)),
  );

// external: a step checks every call in its stretch, so its pages are worth fetching together and
// its calls worth sharing between parallel workers. Postgres expects neither to pay off.
const everyCallInStretch = {
  enable_seqscan: "off",
  enable_indexscan: "off",
  enable_hashjoin: "off",
  enable_mergejoin: "off",
  parallel_setup_cost: "0",
  parallel_tuple_cost: "0",
  min_parallel_table_scan_size: "0",
} as const;

const planned = <A, E, R>(sql: SqlClient.SqlClient, read: Effect.Effect<A, E, R>) =>
  sql`select set_config(key, value, true)
    from jsonb_each_text(${JSON.stringify(everyCallInStretch)}::jsonb)`.pipe(
    Effect.andThen(read),
    Effect.tap(
      () => sql`select set_config(name, reset_val, true) from pg_settings
        where ${sql.in("name", Object.keys(everyCallInStretch))}`,
    ),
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

// external: the end of a step is found by passing over its calls in the order of an index. Only the
// indexes on the organization and on the member have that order for sure, so where a statement
// cannot be stopped no other filter narrows the step. The member is bounded on both sides because
// with = Postgres may follow the organization's calls instead.
const endOfStep = (
  sql: SqlClient.SqlClient,
  { scope, match }: Omit<CallSearchInput, "limit">,
  after: CallAfter | undefined,
  calls: number,
  inSteps: boolean,
) => {
  const filters = "filters" in match ? match.filters : undefined;
  const member = inSteps ? scope.onlyUser : null;
  return sql`select ${exactTime(sql)} as at from hosted_tool_calls c
    where ${sql.and([
      callScope(sql, inSteps ? { ...scope, onlyUser: null } : scope),
      ...(member === null ? [] : [sql`c.user_id >= ${member} and c.user_id <= ${member}`]),
      ...(filters === undefined ? [] : [sql`c.started_at >= ${filters.since}::timestamptz`]),
      ...(filters === undefined || inSteps ? [] : mostSelective(sql, filters)),
      ...(after === undefined
        ? []
        : [sql`(c.started_at, c.id) < (${after.startedAt}::timestamptz, ${after.id})`]),
    ])}
    order by ${member === null ? sql`` : sql`c.user_id, `}c.started_at desc
    offset ${calls - 1} limit 1`;
};

const step = <A, E, R>(
  sql: SqlClient.SqlClient,
  input: Omit<CallSearchInput, "limit">,
  after: CallAfter | undefined,
  calls: number,
  limits: WalkLimits | StepLimits,
  check: (startedFrom: string | undefined) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const [reached] = yield* endOfStep(sql, input, after, calls, "pauseMs" in limits).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Reached)),
    );
    const checked = yield* planned(sql, check(reached?.at));
    return { reached, checked, ms: (yield* Clock.currentTimeMillis) - started };
  });

const letOthersRun = (limits: WalkLimits | StepLimits) =>
  "pauseMs" in limits ? Effect.sleep(limits.pauseMs) : Effect.void;

const nextCalls = (limits: WalkLimits, calls: number, ms: number) =>
  Math.min(
    limits.mostCalls,
    calls * 4,
    Math.max(limits.fewestCalls, Math.floor(limits.stepMs / (Math.max(1, ms) / calls))),
  );

const walk = (sql: SqlClient.SqlClient, input: CallSearchInput, limits: WalkLimits | StepLimits) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const found: Array<(typeof Found.Type)[number]> = [];
    let reachedTo: string | undefined;
    let calls = limits.firstCalls;
    for (;;) {
      const after =
        reachedTo === undefined ? input.after : { startedAt: reachedTo, id: steppedOver };
      const next = step(sql, input, after, calls, limits, (startedFrom) =>
        checkEvery(sql, { ...input, after }, startedFrom, input.limit + 1 - found.length),
      );
      const taken = yield* calls <= limits.fewestCalls
        ? sql.withTransaction(next)
        : unlessSlow(sql, limits.stepLimitMs, limits, next);
      const now = yield* Clock.currentTimeMillis;
      if (taken !== undefined) {
        found.push(...taken.checked);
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
      calls =
        taken === undefined
          ? Math.max(limits.fewestCalls, Math.floor(calls / 8))
          : nextCalls(limits, calls, taken.ms);
      yield* letOthersRun(limits);
    }
  });

export const findCalls = (
  sql: SqlClient.SqlClient,
  input: CallSearchInput,
  limits: WalkLimits | StepLimits = toolCallWalk,
) =>
  Effect.gen(function* () {
    const whole = "wholeCost" in limits ? newestOfAll(sql, input) : newest(sql, input);
    if (
      limits.wholeMs > 0 &&
      !isWalking(input.after) &&
      (!("wholeCost" in limits) ||
        (yield* expectedCheap(sql, input.match, whole, limits.wholeCost)))
    ) {
      const rows = yield* unlessSlow(
        sql,
        limits.wholeMs,
        limits,
        whole.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Found))),
      );
      if (rows !== undefined) {
        const { ids, next } = paged(rows, input.limit);
        return { ids, next, searchedTo: undefined, walked: false };
      }
    }
    return { ...(yield* walk(sql, input, limits)), walked: true };
  });

const Counted = Schema.NonEmptyArray(Schema.Struct({ count: Schema.Number }));

export const countInSteps = (
  sql: SqlClient.SqlClient,
  input: Omit<CallSearchInput, "limit" | "after">,
  most: number,
  limits: StepLimits,
) =>
  Effect.gen(function* () {
    const whole = sql`select count(*)::int as count from hosted_tool_calls c
      where ${callMatching(sql, input)}`;
    if (yield* expectedCheap(sql, input.match, whole, limits.wholeCost)) {
      const [{ count }] = yield* Schema.decodeUnknownEffect(Counted)(yield* whole);
      return Math.min(count, most);
    }
    const started = yield* Clock.currentTimeMillis;
    let after: CallAfter | undefined;
    let counted = 0;
    let calls = limits.firstCalls;
    for (;;) {
      const from = after;
      const { reached, checked, ms } = yield* sql.withTransaction(
        step(sql, { ...input, after: from }, from, calls, limits, (startedFrom) =>
          sql`select count(*)::int as count
            from ${matchingCalls(sql, { ...input, after: from }, startedFrom)} c`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Counted)),
          ),
        ),
      );
      counted += checked[0].count;
      if (counted >= most || reached === undefined) return Math.min(counted, most);
      if ((yield* Clock.currentTimeMillis) - started >= limits.countMs) return undefined;
      after = { startedAt: reached.at, id: steppedOver };
      calls = nextCalls(limits, calls, ms);
      yield* letOthersRun(limits);
    }
  });
