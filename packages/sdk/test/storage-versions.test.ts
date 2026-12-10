import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { sqlAdapter } from "fumadb-effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { column, idColumn, schema, table, type AnySchema } from "fumadb-effect/schema";
import {
  IndexOnlyVersionChangesTables,
  executorDatabase,
  indexOnlyVersion,
  storageSchemas,
  trailingIndexVersions,
} from "../src/implementation/storage-migrations.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import declarations from "./storage-versions.verifies.ts";

const id = () => idColumn("id", Schema.String, { type: "varchar(255)" });
const owner = () => column("owner", Schema.String, { type: "varchar(255)" });
const shapes = [
  () => ({ notes: table("fixture_notes", { id: id(), owner: owner() }) }),
  () => ({
    notes: table("fixture_notes", { id: id(), owner: owner() }),
    tags: table("fixture_tags", { id: id() }),
  }),
  () => ({
    notes: table("fixture_notes", {
      id: id(),
      owner: owner(),
      title: column("title", Schema.NullOr(Schema.String), { type: "varchar(255)" }).default(null),
    }),
  }),
] as const;
const ownerIndex = ["CREATE INDEX IF NOT EXISTS fixture_notes_owner ON fixture_notes (owner)"];
const profileTriggers = [
  "executor_schedules_profile_actor",
  "executor_webhooks_profile_actor",
  "executor_workflow_runs_profile_actor",
];
const profileFunctions = [
  "executor_profile_actor",
  "executor_profile_schedule",
  "executor_profile_webhook",
];
const shippedVersions = storageSchemas.slice(0, -1).map((entry) => entry.version);
const profileVersion = shippedVersions.indexOf("4.0.13");

const leftovers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const triggers = yield* sql<{ readonly tgname: string }>`
    SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'executor_%profile%'
    ORDER BY tgname`;
  const functions = yield* sql<{ readonly proname: string }>`
    SELECT proname FROM pg_proc WHERE proname LIKE 'executor_profile_%' ORDER BY proname`;
  const tables = yield* sql<{ readonly tablename: string }>`
    SELECT tablename FROM pg_tables WHERE tablename = 'executor_app_records'`;
  return {
    triggers: triggers.map((row) => row.tgname),
    functions: functions.map((row) => row.proname),
    tables: tables.map((row) => row.tablename),
  };
});

const step = Schema.Struct({
  kind: Schema.Literals(["table change", "index-only", "index-only over other tables"]),
  shift: Schema.Literals([1, 2]),
});

tests(declarations, {
  "index-only-changes-no-tables": property(
    {
      first: Schema.Literals(["ordinary", "index-only"]),
      steps: Schema.Array(step).check(Schema.isBetweenLength(0, 5)),
    },
    ({ first, steps }) =>
      Effect.sync(() => {
        const ordinary = (shape: number, version: string): AnySchema =>
          schema({ version, tables: (shapes[shape % shapes.length] ?? shapes[0])() });
        const history: Array<AnySchema> = [];
        const indexOnly: Array<boolean> = [];
        let shape = 0;
        let refused: string | undefined;
        const start = ordinary(shape, "1.0.0");
        history.push(first === "ordinary" ? start : indexOnlyVersion(start, "1.0.0", ownerIndex));
        indexOnly.push(first === "index-only");
        if (first === "index-only") refused = "1.0.0";
        steps.forEach((next, index) => {
          const version = `1.0.${index + 1}`;
          const previous = history.at(-1) ?? start;
          if (next.kind === "table change") {
            shape += next.shift;
            history.push(ordinary(shape, version));
            indexOnly.push(false);
          } else if (next.kind === "index-only") {
            history.push(indexOnlyVersion(previous, version, ownerIndex));
            indexOnly.push(true);
          } else {
            history.push(
              indexOnlyVersion(ordinary(shape + next.shift, "0.0.0"), version, ownerIndex),
            );
            indexOnly.push(true);
            refused ??= version;
          }
        });
        const outcome = (() => {
          try {
            return { trailing: [...trailingIndexVersions(history)] };
          } catch (error) {
            if (error instanceof IndexOnlyVersionChangesTables) return { refused: error.version };
            throw error;
          }
        })();
        const lastOrdinary = indexOnly.lastIndexOf(false);
        expect(outcome).toEqual(
          refused === undefined
            ? { trailing: history.slice(lastOrdinary + 1).map((entry) => entry.version) }
            : { refused },
        );
      }),
    { runs: 200 },
  ),
  "upgrades-drop-app-records-and-profile-triggers": property(
    { start: Schema.Literals(["fresh", ...shippedVersions]) },
    ({ start }) =>
      Effect.gen(function* () {
        if (start !== "fresh") {
          const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
            .createMigrator;
          const [first, ...later] = shippedVersions.slice(0, shippedVersions.indexOf(start) + 1);
          yield* (yield* migrator.migrateTo(first ?? start)).execute;
          for (const _ of later) yield* (yield* migrator.up()).execute;
          expect(Option.getOrUndefined(yield* migrator.version)).toBe(start);
          const reachedProfiles = shippedVersions.indexOf(start) >= profileVersion;
          expect(yield* leftovers).toEqual({
            triggers: reachedProfiles ? profileTriggers : [],
            functions: reachedProfiles ? profileFunctions : [],
            tables: ["executor_app_records"],
          });
        }
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        expect(yield* storage.version).toBe(storageSchemas.at(-1)?.version);
        expect(yield* leftovers).toEqual({ triggers: [], functions: [], tables: [] });
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 6, regressions: { production: { start: "4.0.17" }, fresh: { start: "fresh" } } },
  ),
});
