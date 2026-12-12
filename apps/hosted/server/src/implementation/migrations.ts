import type { BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { createDataStepJournal } from "@executor-js/app-management/data-steps";
import { makeExecutorStorage, StorageMigrationFailed } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import * as Migrator from "effect/sql/Migrator";
import { migrateProvisioning } from "./provisioning-schema.ts";
import { migrateGroups } from "./group-schema.ts";
import { migrateResourceAccess, removeGroupAccountConnections } from "./resource-schema.ts";
import { migrateOAuthClientAccess } from "./oauth-client-schema.ts";
import { migrateOrganizationRemovals } from "./organization-removal-schema.ts";
import { migrateApiKeyMemberships } from "./api-key-membership-schema.ts";
import { queueExecutorAppUpgrades } from "./executor-app-upgrades.ts";
import { migrateAppAccountLinks } from "./app-account-schema.ts";
import { migrateToolCallLog } from "./tool-call-log-migration.ts";
import {
  migratePersonalAccountCompatibility,
  migratePersonalAccounts,
} from "./personal-account-schema.ts";
import { migrateFileHandleListing, migrateFileHandles } from "./file-handle-schema.ts";
import {
  migrateTaskInsights,
  migrateTaskInsightsDefaultOn,
  migrateTaskInsightsResponses,
} from "./task-insights-schema.ts";
import { migrateUsageRecords } from "./usage-schema.ts";
import {
  buildOAuthTokenIndexesConcurrently,
  migrateOAuthTokenIndexes,
} from "./oauth-token-indexes.ts";

export class HostedMigrationFailed extends Schema.TaggedError<HostedMigrationFailed>()(
  "HostedMigrationFailed",
  {
    stage: Schema.Literals(["auth", "product"]),
    causeTags: Schema.optionalKey(Schema.Array(Schema.String)),
    sqlState: Schema.optionalKey(Schema.String),
    migrationVersion: Schema.optionalKey(Schema.String),
  },
) {
  override get message() {
    const tags = this.causeTags?.join(" > ") ?? "unknown cause";
    return `${this.stage} migration failed${this.migrationVersion ? ` at executor version ${this.migrationVersion}` : ""}: ${tags}${this.sqlState ? ` (SQLSTATE ${this.sqlState})` : ""}`;
  }
}

export const migrationFailed =
  (stage: HostedMigrationFailed["stage"]) =>
  (cause: unknown): HostedMigrationFailed => {
    if (cause instanceof StorageMigrationFailed)
      return new HostedMigrationFailed({
        stage,
        causeTags: ["StorageMigrationFailed", ...cause.causeTags],
        ...(cause.sqlState === undefined ? {} : { sqlState: cause.sqlState }),
        ...(cause.migrationVersion === undefined
          ? {}
          : { migrationVersion: cause.migrationVersion }),
      });
    const causeTags: Array<string> = [];
    let sqlState: string | undefined;
    let current: unknown = cause;
    for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth++) {
      const tag = Reflect.get(current, "_tag") ?? Reflect.get(current, "name");
      if (typeof tag === "string") causeTags.push(tag);
      const code = Reflect.get(current, "code");
      if (sqlState === undefined && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code))
        sqlState = code;
      current = Reflect.get(current, "cause");
    }
    return new HostedMigrationFailed({
      stage,
      ...(causeTags.length > 0 ? { causeTags } : {}),
      ...(sqlState === undefined ? {} : { sqlState }),
    });
  };

export const migrateProductSteps = (
  table: "private_hosted_migrations" | "private_cloud_migrations" | "private_self_host_migrations",
  steps: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`create table if not exists ${sql(table)} (
      migration_id integer primary key,
      created_at timestamp with time zone not null default now(),
      name text not null
    )`;
    yield* Migrator.make({})({ table, loader: Migrator.fromRecord(steps) });
  }).pipe(
    Effect.catchDefect((error) =>
      error instanceof Migrator.MigrationError
        ? Effect.fail(migrationFailed("product")(error))
        : Effect.die(error),
    ),
    Effect.mapError(migrationFailed("product")),
  );

type ProductMigration = Effect.Effect<void, unknown, SqlClient.SqlClient>;

const hostedBaseMigrations: Record<string, ProductMigration> = {
  "1_baseline": Effect.gen(function* () {
    yield* migrateGroups;
    yield* migrateResourceAccess;
    yield* migrateProvisioning;
    yield* migrateOrganizationRemovals;
  }),
  "2_api_key_memberships": migrateApiKeyMemberships,
  "3_upgrade_executor_apps": queueExecutorAppUpgrades,

  "4_data_steps": createDataStepJournal("private_hosted"),

  "5_upgrade_executor_apps": queueExecutorAppUpgrades,

  "6_upgrade_pinned_executor_apps": queueExecutorAppUpgrades,

  "7_require_connection_targets": Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`alter table hosted_connection_access alter column target set not null`;
  }),

  "8_oauth_client_access": migrateOAuthClientAccess,

  "9_app_account_links": migrateAppAccountLinks,
};

const hostedForkPrefixMigrations: ReadonlyArray<{
  readonly id: number;
  readonly name: string;
  readonly effect: ProductMigration;
}> = [
  { id: 10, name: "file_handles", effect: migrateFileHandles },
  { id: 11, name: "file_handle_listing", effect: migrateFileHandleListing },
  { id: 12, name: "task_insights", effect: migrateTaskInsights },
  { id: 13, name: "task_insights_responses", effect: migrateTaskInsightsResponses },
  { id: 14, name: "task_insights_default_on", effect: migrateTaskInsightsDefaultOn },
];

const hostedForkPrefix: Record<string, ProductMigration> = {
  ...hostedBaseMigrations,
  ...Object.fromEntries(
    hostedForkPrefixMigrations.map((step) => [step.id + "_" + step.name, step.effect]),
  ),
};

type HostedMigrationRow = { readonly migration_id: number; readonly name: string };
type PlannedMigration = {
  readonly id: number;
  readonly name: string;
  readonly effect: ProductMigration;
};
type HostedMigrationPlan = {
  readonly prefix: Record<string, ProductMigration>;
  readonly steps: ReadonlyArray<PlannedMigration>;
};

const HostedMigrationRows = Schema.Array(
  Schema.Struct({ migration_id: Schema.Number, name: Schema.String }),
);

const readHostedMigrationRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* Schema.decodeUnknownEffect(HostedMigrationRows)(
    yield* sql`select migration_id, name from private_hosted_migrations order by migration_id`,
  );
});

const oauthTokenIndexesMigration = {
  name: "oauth_token_indexes",
  effect: migrateOAuthTokenIndexes,
} as const;

const hostedSuffixMigrations: ReadonlyArray<{
  readonly name: string;
  readonly effect: ProductMigration;
}> = [
  { name: "personal_account_compatibility", effect: migratePersonalAccountCompatibility },
  { name: "group_account_connections", effect: removeGroupAccountConnections },
  { name: "tool_call_log", effect: migrateToolCallLog },
  { name: "personal_accounts", effect: migratePersonalAccounts },
  oauthTokenIndexesMigration,
];

const hostedSuffixMigrationNames = new Set([
  ...hostedSuffixMigrations.map((migration) => migration.name),
  "personal_account_legacy_reconciliation",
]);

const usageRecordsId = 28;
const usageRecordsName = "usage_records";
const usageRecordsStep: PlannedMigration = {
  id: usageRecordsId,
  name: usageRecordsName,
  effect: migrateUsageRecords,
};

const accountAccessDefaultsId = 29;
const accountAccessDefaultsName = "account_access_defaults";
const accountAccessDefaultsStep: PlannedMigration = {
  id: accountAccessDefaultsId,
  name: accountAccessDefaultsName,
  effect: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`alter table hosted_account_access alter column kind set default 'personal'`;
    yield* sql`alter table hosted_connection_access alter column destination drop not null`;
  }),
};

const upstreamDropNames = new Map([
  [14, "drop_account_groups"],
  [15, "drop_personal_accounts_backup"],
  [16, "drop_dead_account_and_connection_cols"],
]);

const upstreamLedgerForkSteps: ReadonlyArray<PlannedMigration> = [
  ...hostedForkPrefixMigrations.map((step) => ({ ...step, id: step.id + 11 })),
  {
    id: 26,
    name: "personal_account_compatibility",
    effect: migratePersonalAccountCompatibility,
  },
  {
    id: 27,
    name: "personal_account_legacy_reconciliation",
    effect: migratePersonalAccounts,
  },
];

const makeUpstreamLedgerPlan = (
  rows: ReadonlyArray<HostedMigrationRow>,
): HostedMigrationPlan | undefined => {
  const byId = new Map(rows.map((row) => [row.migration_id, row.name]));
  const upstreamNames = new Map([
    [10, "group_account_connections"],
    [11, "tool_call_log"],
    [12, "personal_accounts"],
    [13, "oauth_token_indexes"],
    ...upstreamDropNames,
  ]);
  for (const [id, name] of upstreamNames)
    if (byId.has(id) && byId.get(id) !== name) return undefined;
  if (rows.some((row) => row.migration_id >= 17 && row.migration_id <= 20)) return undefined;
  if (byId.has(12) && !byId.has(11)) return undefined;
  if (byId.has(13) && !byId.has(11)) return undefined;
  if ((byId.has(14) || byId.has(15) || byId.has(16)) && !byId.has(13)) return undefined;
  if (byId.has(15) && !byId.has(14)) return undefined;
  if (byId.has(16) && !byId.has(15)) return undefined;
  const upstreamDropped = byId.has(14) || byId.has(15) || byId.has(16);
  const compatibilityRecorded = byId.has(26) || byId.has(27);
  if (upstreamDropped && compatibilityRecorded) return undefined;
  const forkSteps = upstreamDropped
    ? upstreamLedgerForkSteps.filter((step) => step.id < 26)
    : upstreamLedgerForkSteps;

  const forkRows = rows.filter((row) => row.migration_id > 20);
  if (forkRows.length > 0 && !byId.has(13)) return undefined;
  const usageRecords = byId.get(usageRecordsId);
  if (usageRecords !== undefined) {
    if (usageRecords !== usageRecordsName) return undefined;
    if (forkSteps.some((step) => !byId.has(step.id))) return undefined;
  }
  const accountAccessDefaults = byId.get(accountAccessDefaultsId);
  if (accountAccessDefaults !== undefined && accountAccessDefaults !== accountAccessDefaultsName)
    return undefined;
  for (const row of forkRows.filter(
    (candidate) =>
      candidate.migration_id !== usageRecordsId &&
      candidate.migration_id !== accountAccessDefaultsId,
  )) {
    const index = forkSteps.findIndex((step) => step.id === row.migration_id);
    if (index === -1 || forkSteps[index]!.name !== row.name) return undefined;
    if (forkSteps.slice(0, index).some((step) => !byId.has(step.id))) return undefined;
  }

  const steps: Array<PlannedMigration> = [];
  if (!byId.has(11)) steps.push({ id: 11, name: "tool_call_log", effect: migrateToolCallLog });
  if (!byId.has(13)) steps.push({ id: 13, ...oauthTokenIndexesMigration });
  steps.push(...forkSteps.filter((step) => !byId.has(step.id)));
  if (usageRecords === undefined) steps.push(usageRecordsStep);
  if (accountAccessDefaults === undefined && !byId.has(15)) steps.push(accountAccessDefaultsStep);
  return { prefix: hostedBaseMigrations, steps };
};

const makeHostedMigrationPlan = (
  rows: ReadonlyArray<HostedMigrationRow>,
): HostedMigrationPlan | undefined => {
  const tenth = rows.find((row) => row.migration_id === 10);
  if (tenth?.name === "group_account_connections") return makeUpstreamLedgerPlan(rows);

  for (const step of hostedForkPrefixMigrations) {
    const row = rows.find((candidate) => candidate.migration_id === step.id);
    if (row !== undefined && row.name !== step.name) return undefined;
  }
  const usageRecords = rows.find((row) => row.migration_id === usageRecordsId);
  if (usageRecords !== undefined && usageRecords.name !== usageRecordsName) return undefined;
  const accountAccessDefaults = rows.find((row) => row.migration_id === accountAccessDefaultsId);
  if (
    accountAccessDefaults !== undefined &&
    accountAccessDefaults.name !== accountAccessDefaultsName
  )
    return undefined;
  if (
    rows.some(
      (row) =>
        row.migration_id > 20 &&
        row.migration_id !== usageRecordsId &&
        row.migration_id !== accountAccessDefaultsId,
    )
  )
    return undefined;

  const suffix = rows.filter((row) => row.migration_id >= 15 && row.migration_id <= 20);
  const first = suffix.find((row) => row.migration_id === 15);
  if (suffix.length > 0 && first === undefined) return undefined;
  if (
    first !== undefined &&
    first.name !== "group_account_connections" &&
    first.name !== "personal_account_compatibility"
  )
    return undefined;

  const seen = new Set<string>();
  for (const row of suffix) {
    if (!hostedSuffixMigrationNames.has(row.name) || seen.has(row.name)) return undefined;
    seen.add(row.name);
  }

  const byName = new Map(suffix.map((row) => [row.name, row]));
  const compatibility = byName.get("personal_account_compatibility");
  const groupCleanup = byName.get("group_account_connections");
  const toolCallLog = byName.get("tool_call_log");
  const personalAccounts = byName.get("personal_accounts");
  const legacyReconciliation = byName.get("personal_account_legacy_reconciliation");
  const oauthTokenIndexes = byName.get("oauth_token_indexes");
  if (usageRecords !== undefined && oauthTokenIndexes === undefined) return undefined;

  if (first?.name === "group_account_connections") {
    if (
      groupCleanup?.migration_id !== 15 ||
      (toolCallLog !== undefined && toolCallLog.migration_id !== 16) ||
      (personalAccounts !== undefined && personalAccounts.migration_id !== 17) ||
      (compatibility !== undefined && compatibility.migration_id !== 18) ||
      (legacyReconciliation !== undefined && legacyReconciliation.migration_id !== 19) ||
      (oauthTokenIndexes !== undefined && oauthTokenIndexes.migration_id !== 20) ||
      (personalAccounts !== undefined && toolCallLog === undefined) ||
      (compatibility !== undefined && toolCallLog === undefined) ||
      (legacyReconciliation !== undefined && compatibility === undefined) ||
      (oauthTokenIndexes !== undefined && legacyReconciliation === undefined)
    )
      return undefined;

    const steps: Array<PlannedMigration> = [];
    if (toolCallLog === undefined)
      steps.push({ id: 16, name: "tool_call_log", effect: migrateToolCallLog });
    if (compatibility === undefined)
      steps.push({
        id: 18,
        name: "personal_account_compatibility",
        effect: migratePersonalAccountCompatibility,
      });
    if (legacyReconciliation === undefined)
      steps.push({
        id: 19,
        name: "personal_account_legacy_reconciliation",
        effect: migratePersonalAccounts,
      });
    if (oauthTokenIndexes === undefined) steps.push({ id: 20, ...oauthTokenIndexesMigration });
    if (usageRecords === undefined) steps.push(usageRecordsStep);
    if (accountAccessDefaults === undefined) steps.push(accountAccessDefaultsStep);
    return { prefix: hostedForkPrefix, steps };
  }

  if (legacyReconciliation !== undefined) return undefined;

  const forkIds = new Map([
    ["personal_account_compatibility", 15],
    ["group_account_connections", 16],
    ["tool_call_log", 17],
    ["personal_accounts", 18],
    ["oauth_token_indexes", 20],
  ]);
  if (
    (compatibility !== undefined && compatibility.migration_id !== 15) ||
    (groupCleanup !== undefined && groupCleanup.migration_id !== 16) ||
    (toolCallLog !== undefined && toolCallLog.migration_id !== 17) ||
    (personalAccounts !== undefined && personalAccounts.migration_id !== 18) ||
    (oauthTokenIndexes !== undefined && oauthTokenIndexes.migration_id !== 20) ||
    (toolCallLog !== undefined && groupCleanup === undefined) ||
    (personalAccounts !== undefined && (groupCleanup === undefined || toolCallLog === undefined)) ||
    (oauthTokenIndexes !== undefined && personalAccounts === undefined)
  )
    return undefined;

  return {
    prefix: hostedForkPrefix,
    steps: hostedSuffixMigrations
      .filter((migration) => !seen.has(migration.name))
      .map((migration) => ({
        id: forkIds.get(migration.name)!,
        ...migration,
      }))
      .concat(usageRecords === undefined ? [usageRecordsStep] : [])
      .concat(accountAccessDefaults === undefined ? [accountAccessDefaultsStep] : []),
  };
};

const plannedMigrationRecord = (
  steps: ReadonlyArray<PlannedMigration>,
): Record<string, ProductMigration> =>
  Object.fromEntries(
    [...steps]
      .sort((left, right) => left.id - right.id)
      .map((step) => [step.id + "_" + step.name, step.effect]),
  );

const runHostedMigrationSteps = (steps: ReadonlyArray<PlannedMigration>) =>
  steps.length === 0
    ? Effect.void
    : migrateProductSteps("private_hosted_migrations", plannedMigrationRecord(steps));

const migrationLock = 641028113;

// external: Postgres session settings and session locks hold only on the connection that set them.
const buildIndexesConcurrently = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const connection = yield* sql.reserve;
  const run = (statement: string) => connection.executeUnprepared(statement, [], undefined);
  yield* Effect.acquireUseRelease(
    run(`select pg_advisory_lock(${migrationLock})`),
    () =>
      run(`set lock_timeout = '1min'`).pipe(
        Effect.andThen(run(`set statement_timeout = 0`)),
        Effect.andThen(buildOAuthTokenIndexesConcurrently(connection)),
      ),
    () =>
      run(`reset lock_timeout`).pipe(
        Effect.andThen(run(`reset statement_timeout`)),
        Effect.andThen(run(`select pg_advisory_unlock(${migrationLock})`)),
        Effect.ignore,
      ),
  );
}).pipe(Effect.scoped, Effect.mapError(migrationFailed("product")));

export const migrateHostedDatabase = (
  options: BetterAuthOptions,
  additional: Effect.Effect<void, HostedMigrationFailed, SqlClient.SqlClient> = Effect.void,
) =>
  Effect.gen(function* () {
    yield* buildIndexesConcurrently;
    yield* migrateHostedSchemas(options, additional);
  });

export const migrateHostedSchemas = (
  options: BetterAuthOptions,
  additional: Effect.Effect<void, HostedMigrationFailed, SqlClient.SqlClient> = Effect.void,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    const migrations = yield* Effect.tryPromise({
      try: () => getMigrations(options),
      catch: migrationFailed("auth"),
    });
    if (migrations.schemaProblems.length > 0)
      return yield* new HostedMigrationFailed({ stage: "auth" });

    yield* storage.checkMigration.pipe(Effect.mapError(migrationFailed("product")));
    yield* Effect.tryPromise({
      try: () => migrations.runMigrations(),
      catch: migrationFailed("auth"),
    });

    const migrationTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`set local lock_timeout = '5s'`;
          yield* sql`set local statement_timeout = '60s'`;
          yield* sql`select pg_advisory_xact_lock(${migrationLock})`;
          return yield* effect;
        }),
      );

    const plan = yield* migrationTransaction(
      Effect.gen(function* () {
        yield* sql`create table if not exists private_hosted_migrations (
          migration_id integer primary key,
          created_at timestamp with time zone not null default now(),
          name text not null
        )`;
        const rows = yield* readHostedMigrationRows;
        const planned = makeHostedMigrationPlan(rows);
        if (planned === undefined)
          return yield* new HostedMigrationFailed({
            stage: "product",
            causeTags: ["UnsupportedHostedMigrationLedger"],
          });
        return planned;
      }),
    );

    yield* migrationTransaction(
      Effect.gen(function* () {
        yield* storage.migrateTables.pipe(Effect.mapError(migrationFailed("product")));
        yield* migrateProductSteps("private_hosted_migrations", plan.prefix);
      }),
    );

    const steps = plan.steps;
    const compatibility = steps.find((step) => step.name === "personal_account_compatibility");
    const beforeCompatibility =
      compatibility === undefined ? [] : steps.filter((step) => step.id < compatibility.id);
    if (beforeCompatibility.length > 0)
      yield* migrationTransaction(runHostedMigrationSteps(beforeCompatibility));

    if (compatibility !== undefined)
      yield* migrationTransaction(runHostedMigrationSteps([compatibility]));

    yield* migrationTransaction(
      Effect.gen(function* () {
        yield* runHostedMigrationSteps(
          compatibility === undefined ? steps : steps.filter((step) => step.id > compatibility.id),
        );
        yield* additional;

        yield* storage.migrate.pipe(Effect.mapError(migrationFailed("product")));
      }),
    );
  });
