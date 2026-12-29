import { expect } from "@effect/vitest";
import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { SqlClient, Statement } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import {
  callMatching,
  type CallAfter,
  type CallFilters,
  type CallMatch,
} from "../src/implementation/tool-call-log-matching.ts";
import declarations from "./tool-call-log-matching.verifies.ts";

const seed = 20261206;

const sql = Statement.make(
  Effect.die("the matching test compiles statements and never runs them"),
  Statement.makeCompiler({
    dialect: "pg",
    placeholder: (index) => `$${index}`,
    onIdentifier: Statement.defaultEscape('"'),
    onRecordUpdate: () => ["", []],
    onCustom: () => ["", []],
  }),
  [],
  undefined,
);

const filterKeys = [
  "member",
  "app",
  "tool",
  "kind",
  "status",
  "source",
  "agent",
  "connection",
  "session",
  "run",
] as const;
type FilterKey = (typeof filterKeys)[number];

const setFilterPredicate: Record<FilterKey, RegExp> = {
  member: /c\.user_id = \$(\d+)/gu,
  app: /c\.app_id = \$(\d+)/gu,
  tool: /c\.tool = \$(\d+)/gu,
  kind: /c\.kind = \$(\d+)/gu,
  status: /else c\.status end\) = \$(\d+)/gu,
  source: /c\.source = \$(\d+)/gu,
  agent: /c\.source_id = \$(\d+)/gu,
  connection: /c\.connection_id = \$(\d+)/gu,
  session: /c\.session_id = \$(\d+)/gu,
  run: /c\.run_id = \$(\d+)/gu,
};

const Value = Schema.NonEmptyString;
const Request = Schema.Struct({
  own: Schema.optional(Value),
  reference: Schema.optional(Value),
  member: Schema.optional(Value),
  app: Schema.optional(Value),
  tool: Schema.optional(Value),
  kind: Schema.optional(Schema.Literals(["query", "mutation", "unrecorded"])),
  status: Schema.optional(Value),
  source: Schema.optional(Value),
  agent: Schema.optional(Value),
  connection: Schema.optional(Value),
  session: Schema.optional(Value),
  run: Schema.optional(Value),
  search: Schema.optional(
    Schema.Struct({ pattern: Value, viewer: Value, named: Schema.optional(Value) }),
  ),
  after: Schema.optional(Schema.Struct({ startedAt: Value, id: Value })),
});
type Request = typeof Request.Type;

const request = Arbitrary.schema(Request);

const otherKind = { query: "mutation", mutation: "query", unrecorded: "unrecorded" } as const;
const sameShapeOtherValues = (from: Request): Request => {
  const other = (value: string) => `other ${value} '$1 is null`;
  const changed = Object.fromEntries(
    filterKeys.flatMap((key) => {
      const value = from[key];
      return value === undefined || key === "kind" ? [] : [[key, other(value)]];
    }),
  );
  return {
    ...changed,
    ...(from.kind === undefined ? {} : { kind: otherKind[from.kind] }),
    ...(from.own === undefined ? {} : { own: other(from.own) }),
    ...(from.reference === undefined ? {} : { reference: other(from.reference) }),
    ...(from.search === undefined
      ? {}
      : {
          search: {
            pattern: other(from.search.pattern),
            viewer: other(from.search.viewer),
            ...(from.search.named === undefined ? {} : { named: other(from.search.named) }),
          },
        }),
    ...(from.after === undefined
      ? {}
      : { after: { startedAt: other(from.after.startedAt), id: other(from.after.id) } }),
  };
};

const compiled = (from: Request) => {
  const filters: CallFilters = {
    since: "2026-01-01T00:00:00.000Z",
    ...Object.fromEntries(filterKeys.map((key) => [key, from[key]])),
  };
  const match: CallMatch =
    from.reference === undefined
      ? {
          filters,
          search:
            from.search === undefined
              ? undefined
              : {
                  ilikePattern: from.search.pattern,
                  viewer: from.search.viewer,
                  nameableAppsJson: from.search.named ?? null,
                },
        }
      : { reference: from.reference };
  const after: CallAfter | undefined = from.after;
  const [text, params] = sql`select c.id from hosted_tool_calls c where ${callMatching(sql, {
    scope: {
      organization: "org",
      onlyUser: from.own ?? null,
      keptSince: "2025-12-01T00:00:00.000Z",
    },
    now: "2026-01-08T00:00:00.000Z",
    match,
    after,
  })}`.compile();
  return { text, params };
};

const boundValues = (text: string, params: ReadonlyArray<unknown>, pattern: RegExp) =>
  Array.from(text.matchAll(pattern), (match) => params[Number(match[1]) - 1]);

const statuses = ["awaiting-approval", "succeeded", "failed", "denied", "expired"] as const;
const expiries = ["past", "future"] as const;
const StoredCall = Schema.Struct({
  status: Schema.Literals(statuses),
  expires: Schema.Literals(expiries),
});
const everyStoredCall = statuses.flatMap((status) =>
  expiries.map((expires) => ({ status, expires })),
);

tests(declarations, {
  "names-only-set-filters": property(
    { request },
    ({ request: asked }, context) =>
      Effect.gen(function* () {
        const { text, params } = compiled(asked);
        const fail = (message: string) =>
          new Violation({ message: `${message}\nrequest ${JSON.stringify(asked)}\nsql ${text}` });
        const filtering = asked.reference === undefined;
        const unrecorded = filtering && asked.kind === "unrecorded";
        const nulls = Array.from(text.matchAll(/[^(\s]+ is null/giu), ([found]) => found);
        if (nulls.join() !== (unrecorded ? "c.kind is null" : ""))
          return yield* fail(
            unrecorded
              ? "the calls without a kind are not asked for"
              : "the SQL guards an unset value",
          );
        if (params.some((param) => param === null || param === undefined))
          return yield* fail("the SQL binds a null value");
        const setCount = filterKeys.filter((key) => asked[key] !== undefined).length;
        context.count(
          !filtering
            ? "reference"
            : setCount === 0
              ? "no filters"
              : setCount === 1
                ? "one filter"
                : "several filters",
        );
        if (filtering && asked.search !== undefined) context.count("search");
        if (unrecorded) context.count("filter kind, not recorded");
        if (asked.after !== undefined) context.count("cursor");
        if (asked.own !== undefined) context.count("own calls only");
        for (const key of filterKeys) {
          const set =
            filtering &&
            asked[key] !== undefined &&
            !(key === "kind" && asked.kind === "unrecorded");
          if (set) context.count(`filter ${key}`);
          const expected = (set ? 1 : 0) + (key === "member" && asked.own !== undefined ? 1 : 0);
          const values = boundValues(text, params, setFilterPredicate[key]);
          if (values.length !== expected)
            return yield* fail(`the ${key} predicate appears other than ${expected} times`);
          if (set && !values.includes(asked[key]))
            return yield* fail(`the ${key} filter's value is not bound to its predicate`);
          if (key === "member" && asked.own !== undefined && !values.includes(asked.own))
            return yield* fail("the own-calls restriction's value is not bound to its predicate");
        }
        const searching = filtering && asked.search !== undefined;
        if (/ilike/u.test(text) !== searching)
          return yield* fail(searching ? "the search is missing" : "an unset search is named");
        if (/c\.id = \$\d+/u.test(text) !== (asked.reference !== undefined))
          return yield* fail("the reference predicate does not follow the request");
        if (/\(c\.started_at, c\.id\) </u.test(text) !== (asked.after !== undefined))
          return yield* fail("the cursor predicate does not follow the request");
        const other = compiled(sameShapeOtherValues(asked));
        if (other.text !== text)
          return yield* fail(`the SQL text changes with the values: ${other.text}`);
        if (other.params.length !== params.length)
          return yield* fail("the bound values change in number with the values");
      }),
    { seed, runs: 1000 },
  ),
  "status-finds-every-call": property(
    {
      calls: Schema.Array(StoredCall).check(Schema.isBetweenLength(0, 20)),
    },
    ({ calls: more }) =>
      Effect.gen(function* () {
        const calls = [...everyStoredCall, ...more];
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table hosted_tool_calls (id text, organization_id text, status text,
          approval_expires_at timestamptz, started_at timestamptz)`;
        const now = "2026-01-08T00:00:00.000Z";
        const at = { past: "2026-01-07T00:00:00.000Z", future: "2026-01-09T00:00:00.000Z" };
        for (const [index, call] of calls.entries())
          yield* sql`insert into hosted_tool_calls values (${`call-${index}`}, 'org',
            ${call.status}, ${at[call.expires]}::timestamptz, '2026-01-06T00:00:00Z')`;
        const shown = calls.map(({ status, expires }) =>
          status === "awaiting-approval" && expires === "past" ? "expired" : status,
        );
        for (const status of statuses) {
          const since = "2026-01-01T00:00:00.000Z";
          const rows = yield* sql`select c.id from hosted_tool_calls c where ${callMatching(sql, {
            scope: { organization: "org", onlyUser: null, keptSince: since },
            now,
            match: { filters: { since, status } },
          })}`;
          expect(rows.map((row) => row.id).toSorted()).toEqual(
            shown.flatMap((one, index) => (one === status ? [`call-${index}`] : [])).toSorted(),
          );
        }
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 2 },
  ),
});
