import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Redacted, Schema } from "effect";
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
  version4019Indexes,
} from "../src/implementation/storage-migrations.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { OAuthClientId, OAuthGrant } from "../src/contracts/oauth.ts";
import { AccountId, OwnerId } from "../src/contracts/shared.ts";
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
const appRecordsDropped = shippedVersions.indexOf("4.0.18");
const legacyTableSince = {
  executor_installations: "4.0.0",
  executor_oauth_clients: "4.0.0",
  executor_profile_app_copies: "4.0.13",
};
const unusedIndexSince = {
  executor_installations_owner_app: "4.0.11",
  executor_stored_oauth_clients_owner_provider: "4.0.10",
  executor_tool_search_listings_target: "4.0.9",
};
const retiredColumnSince = {
  "executor_scheduled_runs.installation": "4.0.0",
  "executor_schedules.installation": "4.0.0",
  "executor_stored_oauth_client_credentials.provider": "4.0.10",
  "executor_stored_oauth_clients.provider": "4.0.10",
  "executor_tool_search_listings.profile": "4.0.9",
  "executor_webhooks.installation": "4.0.0",
  "executor_webhooks.installation_revision": "4.0.0",
  "executor_workflow_runs.installation": "4.0.0",
  "executor_workflow_runs.installation_revision": "4.0.0",
};
const legacyTables = Object.keys(legacyTableSince);
const unusedIndexes = Object.keys(unusedIndexSince);
const retiredColumns = Object.keys(retiredColumnSince);
const shippedIndex = (version: string) => shippedVersions.findIndex((entry) => entry === version);
const presentAt = (start: string, since: Record<string, string>) =>
  Object.entries(since)
    .filter(([, version]) => shippedIndex(start) >= shippedIndex(version))
    .map(([name]) => name)
    .toSorted();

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

const legacyCatalog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT tablename AS name FROM pg_tables WHERE ${sql.in("tablename", legacyTables)}`;
  const indexes = yield* sql<{ readonly name: string }>`
    SELECT indexname AS name FROM pg_indexes WHERE ${sql.in("indexname", unusedIndexes)}`;
  const columns = yield* sql<{ readonly name: string }>`
    SELECT table_name || '.' || column_name AS name FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND ${sql.in("table_name", [...new Set(retiredColumns.map((name) => name.split(".")[0] ?? name))])}`;
  const names = (rows: ReadonlyArray<{ readonly name: string }>) =>
    rows.map((row) => row.name).toSorted();
  return {
    tables: names(tables),
    indexes: names(indexes),
    columns: names(columns).filter((name) => retiredColumns.includes(name)),
  };
});

const migrateToShipped = (start: (typeof shippedVersions)[number]) =>
  Effect.gen(function* () {
    const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
      .createMigrator;
    const [first, ...later] = shippedVersions.slice(0, shippedVersions.indexOf(start) + 1);
    yield* (yield* migrator.migrateTo(first ?? start)).execute;
    for (const _ of later) yield* (yield* migrator.up()).execute;
    expect(Option.getOrUndefined(yield* migrator.version)).toBe(start);
  });

const upgradeTo = (target: (typeof shippedVersions)[number]) =>
  Effect.gen(function* () {
    const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
      .createMigrator;
    const reached = shippedIndex(Option.getOrElse(yield* migrator.version, () => target));
    for (const _ of shippedVersions.slice(reached + 1, shippedIndex(target) + 1))
      yield* (yield* migrator.up()).execute;
    expect(Option.getOrUndefined(yield* migrator.version)).toBe(target);
  });

const freshAt4019 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const migrator = yield* executorDatabase.client(sqlAdapter({ provider: "postgresql" }))
    .createMigrator;
  yield* (yield* migrator.migrateTo("4.0.19")).execute;
  for (const statement of version4019Indexes) yield* sql.unsafe(statement).unprepared;
});

const ormAt4019 = () =>
  executorDatabase.client(sqlAdapter({ provider: "postgresql" })).orm("4.0.19");

type StorageSince4019 = Omit<ReturnType<typeof ormAt4019>, "schema">;

const storedOAuthClientsRoundTrip = (db: StorageSince4019, suffix: string) =>
  Effect.gen(function* () {
    const owner = OwnerId.make("organization:fixture");
    const client = OAuthClientId.make(`oac_fixture_${suffix}`);
    const createdAt = new Date(0);
    yield* db.create("storedOAuthClients", {
      id: client,
      owner,
      issuer: "https://issuer.example",
      clientId: "fixture-client",
      source: "manual",
      hasSecret: false,
      automaticKey: null,
      confirmed: false,
      encrypted: new Uint8Array([1]),
      createdAt,
    });
    yield* db.create("storedOAuthClientCredentials", {
      id: `fixture-digest-${suffix}`,
      owner,
      client,
      withdrawal: null,
      createdAt,
    });
    expect(
      yield* db.findFirst("storedOAuthClients", { where: (b) => b("id", "=", client) }),
    ).toMatchObject({ owner, issuer: "https://issuer.example" });
    expect(
      yield* db.findFirst("storedOAuthClientCredentials", {
        where: (b) => b("id", "=", `fixture-digest-${suffix}`),
      }),
    ).toMatchObject({ owner, client });
  });

const machineAccount = AccountId.make("acc_fixture_machine");
const machineGrantAt4020 = {
  grant: "client_credentials",
  server: { issuer: "https://issuer.example", token_endpoint: "https://issuer.example/token" },
  client: {
    client_id: "fixture-client",
    client_secret: "fixture-secret",
    token_endpoint_auth_method: "client_secret_basic",
  },
  scopes: ["fixture:read"],
  response: { type: "object", properties: { access_token: { type: "string" } } },
  fields: { access_token: "fixture-access" },
  expiresAt: 1_900_000_000_000,
};

const scopeKey = "executor_workflow_runs_scope_key";
const contextKey = "executor_webhooks_context_key";
const cleanUniqueIndexes = [
  "CREATE UNIQUE INDEX executor_webhooks_context_key ON executor_webhooks USING btree (app, COALESCE(actor, ''::character varying), subscription_key) WHERE ((status)::text <> 'stopped'::text)",
  "CREATE UNIQUE INDEX executor_workflow_runs_scope_key ON executor_workflow_runs USING btree (app, COALESCE(actor, ''::character varying), scope, start_key)",
];
const uniqueKeyIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly definition: string }>`
    SELECT indexdef AS definition FROM pg_indexes
      WHERE ${sql.in("indexname", [scopeKey, contextKey])} ORDER BY indexname`;
  return rows.map((row) => row.definition.replace(/ ON \w+\./, " ON "));
});

const longKey = (name: string) => `${name}-`.padEnd(128, "k");
const runKey = longKey("fixture-start");
const hookKey = longKey("fixture-hook");
const collidingRuns = [
  { id: "run_kept", installation: null, scope: "user", createdAt: 1 },
  { id: "run_newer", installation: "ins_b", scope: "user", createdAt: 3 },
  { id: "run_older", installation: "ins_c", scope: "user", createdAt: 2 },
  { id: "run_other_scope", installation: "ins_b", scope: "app", createdAt: 4 },
] as const;
const collidingHooks = [
  { id: "whk_kept", installation: "ins_b", status: "active", createdAt: 2 },
  { id: "whk_older", installation: "ins_c", status: "active", createdAt: 1 },
  { id: "whk_stopping", installation: "ins_a", status: "stopping", createdAt: 3 },
  { id: "whk_stopped", installation: "ins_d", status: "stopped", createdAt: 4 },
] as const;
const keptKeys = new Set(["run_kept", "run_other_scope", "whk_kept", "whk_stopped"]);

const insertCollisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const run of collidingRuns)
    yield* sql`INSERT INTO executor_workflow_runs (id, app, installation, owner, start_key,
        deployment, name, accounts, status, failure, encrypted, created_at, actor, scope)
      VALUES (${run.id}, 'app_fixture', ${run.installation}, 'organization:fixture', ${runKey},
        'dpl_fixture', 'fixture', '{}', 'completed', NULL, decode('01', 'hex'),
        to_timestamp(${run.createdAt}), 'user:fixture', ${run.scope})`;
  for (const hook of collidingHooks)
    yield* sql`INSERT INTO executor_webhooks (id, app, installation, owner, subscription_key,
        deployment, name, source_account, callback_url, accounts, status, revision, lease_until,
        failure, encrypted, created_at, actor)
      VALUES (${hook.id}, 'app_fixture', ${hook.installation}, 'organization:fixture', ${hookKey},
        'dpl_fixture', 'fixture', 'acc_fixture', 'https://callback.example', '{}', ${hook.status},
        'rev', to_timestamp(0), NULL, decode('01', 'hex'), to_timestamp(${hook.createdAt}),
        'user:fixture')`;
});

const collisionKeys = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly id: string;
    readonly key: string;
    readonly status: string;
    readonly hash: string;
  }>`
    SELECT id, start_key AS key, status, md5(id) AS hash FROM executor_workflow_runs
    UNION ALL SELECT id, subscription_key, status, md5(id) FROM executor_webhooks`;
});
const byId = (a: { readonly id: string }, b: { readonly id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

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
          yield* migrateToShipped(start);
          const reached = shippedVersions.indexOf(start);
          const reachedProfiles = reached >= profileVersion && reached < appRecordsDropped;
          expect(yield* leftovers).toEqual({
            triggers: reachedProfiles ? profileTriggers : [],
            functions: reachedProfiles ? profileFunctions : [],
            tables: reached < appRecordsDropped ? ["executor_app_records"] : [],
          });
        }
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        expect(yield* storage.version).toBe(storageSchemas.at(-1)?.version);
        expect(yield* leftovers).toEqual({ triggers: [], functions: [], tables: [] });
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 6, regressions: { production: { start: "4.0.17" }, fresh: { start: "fresh" } } },
  ),
  "upgrades-drop-legacy-tables-keep-retired-columns": property(
    { start: Schema.Literals(["fresh", ...shippedVersions]) },
    ({ start }) =>
      Effect.gen(function* () {
        if (start === "fresh") yield* freshAt4019;
        else {
          yield* migrateToShipped(start);
          expect(yield* legacyCatalog).toEqual({
            tables: presentAt(start, legacyTableSince),
            indexes: presentAt(start, unusedIndexSince),
            columns: presentAt(start, retiredColumnSince),
          });
          yield* upgradeTo("4.0.19");
        }
        expect(yield* legacyCatalog).toEqual({
          tables: [],
          indexes: [],
          columns: start === "fresh" ? [] : retiredColumns.toSorted(),
        });
        const db = ormAt4019();
        yield* storedOAuthClientsRoundTrip(db, "4019");
        for (const name of [
          "workflowRuns",
          "webhooks",
          "schedules",
          "scheduledRuns",
          "toolSearchListings",
        ] as const)
          expect(yield* db.findMany(name, {})).toEqual([]);
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 6, regressions: { production: { start: "4.0.18" }, fresh: { start: "fresh" } } },
  ),
  "upgrades-drop-retired-columns-rebuild-unique-keys": property(
    {
      start: Schema.Literals(["fresh", "fresh 4.0.19", ...shippedVersions]),
      collide: Schema.Boolean,
    },
    ({ start, collide }) =>
      Effect.gen(function* () {
        const upgraded = start !== "fresh" && start !== "fresh 4.0.19";
        if (start === "fresh 4.0.19") yield* freshAt4019;
        else if (upgraded) yield* migrateToShipped(start);
        if (upgraded && collide) {
          if (shippedIndex(start) < shippedIndex("4.0.18")) yield* upgradeTo("4.0.18");
          yield* insertCollisions;
        }
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        expect(yield* storage.version).toBe(storageSchemas.at(-1)?.version);
        expect(yield* legacyCatalog).toEqual({ tables: [], indexes: [], columns: [] });
        expect(yield* uniqueKeyIndexes).toEqual(cleanUniqueIndexes);
        const stored = (yield* collisionKeys).toSorted(byId);
        const hashes = new Map(stored.map((row) => [row.id, row.hash]));
        expect(stored.map(({ hash: _hash, ...row }) => row)).toEqual(
          upgraded && collide
            ? [...collidingHooks, ...collidingRuns]
                .map((row) => {
                  const key = row.id.startsWith("whk_") ? hookKey : runKey;
                  return {
                    id: row.id,
                    key: keptKeys.has(row.id)
                      ? key
                      : `${key.slice(0, 95)}:${hashes.get(row.id) ?? ""}`,
                    status: "status" in row ? row.status : "completed",
                  };
                })
                .toSorted(byId)
            : [],
        );
        const previous = ormAt4019();
        yield* storedOAuthClientsRoundTrip(previous, "4019");
        yield* storedOAuthClientsRoundTrip(storage.orm("4.0.21"), "4021");
        const seeded = upgraded && collide;
        const stores: ReadonlyArray<StorageSince4019> = [previous, storage.orm("4.0.21")];
        for (const db of stores) {
          expect(yield* db.findMany("workflowRuns", {})).toHaveLength(
            seeded ? collidingRuns.length : 0,
          );
          expect(yield* db.findMany("webhooks", {})).toHaveLength(
            seeded ? collidingHooks.length : 0,
          );
          for (const name of ["schedules", "scheduledRuns", "toolSearchListings"] as const)
            expect(yield* db.findMany(name, {})).toEqual([]);
        }
      }).pipe(Effect.provide(pgliteLayer())),
    {
      runs: 8,
      regressions: {
        production: { start: "4.0.19", collide: true },
        preSplit: { start: "4.0.18", collide: true },
        freshAt4019: { start: "fresh 4.0.19", collide: false },
        fresh: { start: "fresh", collide: false },
      },
    },
  ),
  "grants-saved-at-4020-read-at-4021": property(
    { start: Schema.Literals(["4.0.19", "4.0.20"]) },
    ({ start }) =>
      Effect.gen(function* () {
        const credentials = yield* aesGcmCredentials(
          Redacted.make("01".repeat(32)),
          globalThis.crypto,
        );
        yield* migrateToShipped(start);
        yield* ormAt4019().create("oauthGrants", {
          id: machineAccount,
          encrypted: yield* credentials.encrypt(machineAccount, Redacted.make(machineGrantAt4020)),
          status: "ready_fixture",
          updatedAt: new Date(0),
        });
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const row = yield* storage
          .orm("4.0.21")
          .findFirst("oauthGrants", { where: (b) => b("id", "=", machineAccount) });
        expect(row).toMatchObject({ status: "ready_fixture", subjectAccount: null });
        const saved = yield* credentials.decrypt(
          machineAccount,
          Redacted.make(row?.encrypted ?? new Uint8Array()),
        );
        const grant = Option.getOrUndefined(
          yield* Schema.decodeUnknownEffect(OAuthGrant)(Redacted.value(saved)).pipe(Effect.option),
        );
        expect(grant).toEqual(machineGrantAt4020);
        expect(
          grant === undefined ? undefined : yield* Schema.encodeUnknownEffect(OAuthGrant)(grant),
        ).toEqual(machineGrantAt4020);
      }).pipe(Effect.provide(pgliteLayer())),
    { runs: 2 },
  ),
});
