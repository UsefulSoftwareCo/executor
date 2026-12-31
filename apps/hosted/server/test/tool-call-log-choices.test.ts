import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import {
  agentChoices,
  appChoices,
  connectionChoices,
  memberChoices,
  ownChoices,
} from "../src/implementation/tool-call-log-choices.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";
import declarations from "./tool-call-log-choices.verifies.ts";

const Call = Schema.Struct({
  organization: Schema.Literals(["here", "here", "here", "elsewhere"]),
  user: Schema.NullOr(Schema.Literals(["ada", "ben", "left"])),
  source: Schema.NullOr(Schema.Literals(["key-1", "key-2", "grant-1", "grant-2"])),
  connection: Schema.NullOr(Schema.Literals(["connection-1", "connection-2"])),
  app: Schema.Literals(["app-1", "app-2", "app-3"]),
  tool: Schema.NullOr(Schema.Literals(["list", "read", "write"])),
  old: Schema.Literals([false, false, true]),
});
type Call = typeof Call.Type;

const ownerOf = { "key-1": "ada", "key-2": "left", "grant-1": "ada", "grant-2": "ben" } as const;
const start = Date.UTC(2026, 11, 1);
const day = 86_400_000;
const since = new Date(start).toISOString();

interface Row extends Call {
  readonly at: number;
  readonly name: string;
}

const stored = (calls: ReadonlyArray<Call>): ReadonlyArray<Row> =>
  calls.map((call, index) => ({
    ...call,
    user:
      call.source !== null
        ? ownerOf[call.source]
        : call.user === "left" && call.organization === "here"
          ? "ada"
          : call.user,
    at: start + (call.old ? -day : 0) + index * 1000,
    name: `at ${index}`,
  }));

const latest = (rows: ReadonlyArray<Row>, key: (row: Row) => string | null) => {
  const found = new Map<string, string>();
  for (const row of rows.toSorted((a, b) => b.at - a.at)) {
    const id = key(row);
    if (id !== null && !found.has(id)) found.set(id, row.name);
  }
  return [...found].map(([id, name]) => ({ id, name }));
};

const named = (rows: ReadonlyArray<unknown>) =>
  Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })))(
    rows,
  );

tests(declarations, {
  "same-as-reading-every-call": property(
    { calls: Schema.Array(Call).check(Schema.isBetweenLength(0, 40)) },
    ({ calls }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`create table organization (id text primary key)`;
        yield* sql`create table "user" (id text primary key, name text, email text, image text)`;
        yield* sql`create table member (id text, "organizationId" text, "userId" text)`;
        yield* sql`create table "mcpGrant" (id text, "clientId" text)`;
        yield* sql`create table "oauthClient" ("clientId" text, icon text)`;
        yield* migrateToolCallLog;
        yield* sql`insert into organization values ('here'), ('elsewhere')`;
        yield* sql`insert into "user" (id, email) values ('ada', 'ada@example.com'),
          ('ben', 'ben@example.com'), ('left', 'left@example.com')`;
        yield* sql`insert into member values ('1', 'here', 'ada'), ('2', 'here', 'ben'),
          ('3', 'elsewhere', 'left')`;
        const rows = stored(calls);
        for (const [index, row] of rows.entries())
          yield* sql`insert into hosted_tool_calls (id, organization_id, user_id, user_name, source,
              source_id, source_name, connection_id, connection_name, app_id, app_name, tool,
              status, started_at)
            values (${`call-${index}`}, ${row.organization}, ${row.user}, ${row.name},
              ${row.source === null ? "dashboard" : row.source.startsWith("key") ? "api-key" : "agent"},
              ${row.source}, ${row.name}, ${row.connection}, ${row.name}, ${row.app}, ${row.name},
              ${row.tool}, 'succeeded', ${new Date(row.at).toISOString()}::timestamptz)`;

        const scope = { organization: "here", since };
        const visible = rows.filter((row) => row.organization === "here" && row.at >= start);
        for (const smallLog of [false, true])
          expect(named(yield* memberChoices(sql, scope, smallLog))).toEqual(
            latest(visible, (row) => row.user),
          );
        expect(named(yield* appChoices(sql, scope))).toEqual(latest(visible, (row) => row.app));
        expect(named(yield* agentChoices(sql, scope, null))).toEqual(
          latest(visible, (row) => row.source),
        );
        expect(named(yield* connectionChoices(sql, scope))).toEqual(
          latest(visible, (row) => row.connection),
        );

        const mine = visible.filter((row) => row.user === "ada");
        const own = ownChoices(sql, scope, "ada");
        expect(named(yield* own.members)).toEqual(latest(mine, (row) => row.user));
        expect(named(yield* own.apps)).toEqual(latest(mine, (row) => row.app));
        expect(named(yield* own.connections)).toEqual(latest(mine, (row) => row.connection));
        expect(named(yield* agentChoices(sql, scope, "ada"))).toEqual(
          latest(mine, (row) => row.source),
        );
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 4 },
  ),
});
