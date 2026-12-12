import { expect } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { property, tests } from "@executor-js/lab";
import { migrateHostedSchemas } from "@executor-js/hosted-server/migrations";
import { makeAuthDatabase } from "@executor-js/mcp-auth/node-database";
import { Redacted, ConfigProvider, Effect, FileSystem, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { persistentPgliteLayer } from "fumadb-effect/pglite";
import {
  selfHostAuthOptions,
  selfHostAuthSettings,
} from "../../apps/hosted/self-host/src/implementation/auth-options.ts";
import declarations from "./hosted-migration-ledgers.verifies.ts";

type Step = { readonly id: number; readonly name: string };
type Layout = "fork" | "origin" | "upstream";

const step = (id: number, name: string): Step => ({ id, name });
const numbered = (names: ReadonlyArray<string>, from: number) =>
  names.map((name, index) => step(from + index, name));

const base = numbered(
  [
    "baseline",
    "api_key_memberships",
    "upgrade_executor_apps",
    "data_steps",
    "upgrade_executor_apps",
    "upgrade_pinned_executor_apps",
    "require_connection_targets",
    "oauth_client_access",
    "app_account_links",
  ],
  1,
);
const forkFileSteps = numbered(
  [
    "file_handles",
    "file_handle_listing",
    "task_insights",
    "task_insights_responses",
    "task_insights_default_on",
  ],
  10,
);

const chains: Record<
  Layout,
  { readonly first: ReadonlyArray<Step>; readonly later: ReadonlyArray<Step> }
> = {
  fork: {
    first: base,
    later: [
      ...forkFileSteps,
      step(15, "personal_account_compatibility"),
      step(16, "group_account_connections"),
      step(17, "tool_call_log"),
      step(18, "personal_accounts"),
      step(20, "oauth_token_indexes"),
    ],
  },
  origin: {
    first: [...base, ...forkFileSteps],
    later: [
      step(15, "group_account_connections"),
      step(16, "tool_call_log"),
      step(17, "personal_accounts"),
      step(18, "personal_account_compatibility"),
      step(19, "personal_account_legacy_reconciliation"),
      step(20, "oauth_token_indexes"),
    ],
  },
  upstream: {
    first: [...base, step(10, "group_account_connections")],
    later: [
      step(11, "tool_call_log"),
      step(12, "personal_accounts"),
      step(13, "oauth_token_indexes"),
      ...numbered(
        [
          "file_handles",
          "file_handle_listing",
          "task_insights",
          "task_insights_responses",
          "task_insights_default_on",
          "personal_account_compatibility",
          "personal_account_legacy_reconciliation",
        ],
        21,
      ),
    ],
  },
};

const ledgerAt = (layout: Layout, applied: number) => {
  const { first, later } = chains[layout];
  const minimum = layout === "origin" ? 1 : 0;
  return [...first, ...later.slice(0, Math.max(applied, minimum))];
};

const nameOf = (layout: Layout) => {
  const known = new Map(
    [...chains[layout].first, ...chains[layout].later].map((row) => [row.id, row.name]),
  );
  known.set(28, "usage_records");
  known.set(29, "account_access_defaults");
  return (id: number) => known.get(id) ?? `unknown ${id}`;
};

const finishedLedger = (layout: Layout, applied: number) => {
  const ids = new Set(ledgerAt(layout, applied).map((row) => row.id));
  const planned =
    layout === "fork"
      ? [10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 28, 29]
      : layout === "origin"
        ? [16, 18, 19, 20, 28, 29]
        : [11, 13, 21, 22, 23, 24, 25, 26, 27, 28, 29];
  for (const id of planned) ids.add(id);
  const name = nameOf(layout);
  return [...ids].toSorted((a, b) => a - b).map((id) => `${id}_${name(id)}`);
};

const environment = ConfigProvider.fromUnknown({
  BETTER_AUTH_URL: "https://executor.invalid",
  BETTER_AUTH_SECRET: "s".repeat(48),
});

const upgrade = Effect.gen(function* () {
  const settings = yield* selfHostAuthSettings;
  const db = yield* makeAuthDatabase;
  yield* migrateHostedSchemas({
    ...selfHostAuthOptions(settings, [], null),
    database: { db, type: "postgres", transaction: true },
    secret: Redacted.value(settings.secret),
  });
});

const attempt = upgrade.pipe(
  Effect.match({
    onFailure: (failure) =>
      failure._tag === "HostedMigrationFailed"
        ? (failure.causeTags ?? [failure._tag])
        : [failure._tag],
    onSuccess: () => "upgraded" as const,
  }),
);

const onDatabase = <A, E, R>(directory: string, use: Effect.Effect<A, E, R>) =>
  Effect.scoped(use).pipe(
    Effect.provide(persistentPgliteLayer(directory)),
    Effect.provideService(ConfigProvider.ConfigProvider, environment),
  );

const ledger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly migration_id: number;
    readonly name: string;
    readonly created_at: string;
  }>`select migration_id, name, created_at::text as created_at from private_hosted_migrations order by migration_id`;
});

const ledgerNames = Effect.map(ledger, (rows) =>
  rows.map((row) => `${row.migration_id}_${row.name}`),
);

const tables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`select table_name as name
    from information_schema.tables where table_schema = 'public' order by table_name`;
  return rows.map((row) => row.name);
});

const present = (name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly present: boolean;
    }>`select to_regclass(${`public."${name}"`}) is not null as present`;
    return row?.present === true;
  });

const tokenIndexes = [
  "oauthAccessToken_referenceId_expiresAt_idx",
  "oauthAccessToken_referenceId_createdAt_idx",
  "oauthRefreshToken_referenceId_live_idx",
  "oauthRefreshToken_referenceId_createdAt_idx",
  "oauthConsent_referenceId_idx",
];

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    values ('user-kept', 'Kept', 'kept@example.com', true, now(), now())`;
  yield* sql`insert into organization (id, name, slug, "createdAt")
    values ('org-kept', 'Kept', 'kept', now())`;
  yield* sql`insert into hosted_groups (id, organization_id, name)
    values ('group-kept', 'org-kept', 'Kept group')`;
  yield* sql`insert into hosted_tool_calls (id, organization_id, source, app_id, app_name, status, started_at)
    values ('call-kept', 'org-kept', 'agent', 'app', 'App', 'succeeded', now())`;
  yield* sql`insert into hosted_file_handles (id, owner, state, content_type, expires_at)
    values ('handle-kept', 'org-kept', 'pending', 'text/plain', now() + interval '1 day')`;
  yield* sql`insert into hosted_organization_task_settings (organization_id, record_arguments, retention_days)
    values ('org-kept', false, 90)`;
});

const kept = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const names = yield* sql<{ readonly id: string }>`select id from hosted_groups`;
  const calls = yield* sql<{ readonly id: string }>`select id from hosted_tool_calls`;
  const handles = yield* sql<{ readonly id: string }>`select id from hosted_file_handles`;
  const settings = yield* sql<{
    readonly retention_days: number;
  }>`select retention_days from hosted_organization_task_settings`;
  return {
    groups: names.map((row) => row.id),
    calls: calls.map((row) => row.id),
    handles: handles.map((row) => row.id),
    retention: settings.map((row) => row.retention_days),
  };
});

const leftBehind = (rows: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const recorded = new Set(rows.map((row) => row.name));
    if (!recorded.has("tool_call_log")) {
      yield* sql`drop table hosted_tool_call_accounts`;
      yield* sql`drop table hosted_tool_calls`;
    }
    if (!recorded.has("file_handles")) {
      yield* sql`drop table hosted_file_handles`;
      yield* sql`drop table hosted_organization_blob_settings`;
    }
    if (!recorded.has("task_insights")) {
      yield* sql`drop table hosted_organization_task_settings`;
      yield* sql`drop table hosted_organization_setting_audit`;
    }
    if (!recorded.has("usage_records")) yield* sql`drop table if exists hosted_usage_tool_calls`;
    if (!recorded.has("oauth_token_indexes"))
      for (const index of tokenIndexes) yield* sql.unsafe(`drop index if exists "${index}"`);
    yield* sql`delete from private_hosted_migrations`;
    for (const row of rows)
      yield* sql`insert into private_hosted_migrations (migration_id, name) values (${row.id}, ${row.name})`;
  });

const withNodeServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(NodeServices.layer));

const template = withNodeServices(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-hosted-template-" });
    yield* onDatabase(directory, upgrade.pipe(Effect.andThen(seed)));
    return directory;
  }),
);

const copyOfTemplate = (source: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-hosted-ledgers-" });
    yield* fs.copy(source, directory, { overwrite: true });
    return directory;
  });

const layouts = ["fork", "origin", "upstream"] as const;

const unknownLedgers: Record<string, ReadonlyArray<Step>> = {
  "tenth-step-named-by-no-build": [...base, step(10, "written_by_nobody")],
  "fork-suffix-with-its-first-step-missing": [
    ...ledgerAt("fork", 5),
    step(16, "group_account_connections"),
  ],
  "origin-step-under-another-id": [...ledgerAt("origin", 1), step(17, "tool_call_log")],
  "fork-ledger-from-a-newer-build": [...ledgerAt("fork", 11), step(28, "from_a_newer_build")],
  "upstream-with-a-fork-id-it-never-used": [...ledgerAt("upstream", 3), step(15, "tool_call_log")],
  "upstream-fork-step-before-its-predecessor": [
    ...ledgerAt("upstream", 3),
    step(22, "file_handle_listing"),
  ],
  "usage-records-under-another-name": [
    ...ledgerAt("fork", chains.fork.later.length),
    step(28, "written_by_nobody"),
  ],
  "usage-records-after-an-unfinished-fork-ledger": [
    ...ledgerAt("fork", 6),
    step(28, "usage_records"),
  ],
  "usage-records-after-an-unfinished-origin-ledger": [
    ...ledgerAt("origin", 2),
    step(28, "usage_records"),
  ],
  "usage-records-after-an-unfinished-upstream-ledger": [
    ...ledgerAt("upstream", 5),
    step(28, "usage_records"),
  ],
};

tests(declarations, {
  "every-shipped-ledger-upgrades-keeping-its-data": property(
    {
      layout: Schema.Literals(layouts),
      applied: Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    },
    ({ layout, applied: wanted }, { reached, setup }) =>
      withNodeServices(
        Effect.gen(function* () {
          const applied = Math.min(wanted, chains[layout].later.length);
          reached(layout);
          const start = ledgerAt(layout, applied);
          const directory = yield* copyOfTemplate(setup);
          yield* onDatabase(directory, leftBehind(start));

          const upgraded = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              const outcome = yield* attempt;
              return {
                outcome,
                names: yield* ledgerNames,
                rows: yield* ledger,
                kept: yield* kept,
                tokens: yield* Effect.forEach(tokenIndexes, present),
                tables: yield* Effect.forEach(
                  [
                    "hosted_tool_calls",
                    "hosted_tool_call_accounts",
                    "hosted_file_handles",
                    "hosted_organization_blob_settings",
                    "hosted_organization_task_settings",
                    "hosted_organization_setting_audit",
                  ],
                  present,
                ),
              };
            }),
          );
          expect(upgraded.outcome).toEqual("upgraded");
          expect(upgraded.names).toEqual(finishedLedger(layout, applied));
          expect(upgraded.tokens).toEqual(tokenIndexes.map(() => true));
          expect(upgraded.tables).toEqual([true, true, true, true, true, true]);
          const recorded = new Set(start.map((row) => row.name));
          expect(upgraded.kept).toEqual({
            groups: ["group-kept"],
            calls: recorded.has("tool_call_log") ? ["call-kept"] : [],
            handles: recorded.has("file_handles") ? ["handle-kept"] : [],
            retention: recorded.has("task_insights") ? [90] : [],
          });

          const again = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              const before = { rows: yield* ledger, kept: yield* kept, tables: yield* tables };
              const outcome = yield* attempt;
              return {
                outcome,
                before,
                after: { rows: yield* ledger, kept: yield* kept, tables: yield* tables },
              };
            }),
          );
          expect(again.outcome).toEqual("upgraded");
          expect(again.after).toEqual(again.before);
          expect(again.after.rows).toEqual(upgraded.rows);
        }),
      ),
    { runs: 12, mustReach: [...layouts], setup: template },
  ),
  "usage-records-step-recorded-is-accepted-untouched": property(
    { layout: Schema.Literals(layouts) },
    ({ layout }, { reached, setup }) =>
      withNodeServices(
        Effect.gen(function* () {
          reached(layout);
          const rows = [
            ...ledgerAt(layout, chains[layout].later.length),
            step(28, "usage_records"),
            step(29, "account_access_defaults"),
          ];
          const directory = yield* copyOfTemplate(setup);
          yield* onDatabase(directory, leftBehind(rows));
          const before = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              return { rows: yield* ledger, kept: yield* kept, tables: yield* tables };
            }),
          );
          const outcome = yield* onDatabase(directory, attempt);
          const after = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              return { rows: yield* ledger, kept: yield* kept, tables: yield* tables };
            }),
          );
          expect(outcome).toEqual("upgraded");
          expect(after).toEqual(before);
          expect(after.rows.map((row) => `${row.migration_id}_${row.name}`)).toEqual(
            rows.map((row) => `${row.id}_${row.name}`),
          );
        }),
      ),
    { runs: 6, mustReach: [...layouts], setup: template },
  ),
  "unknown-ledger-changes-nothing": property(
    { ledger: Schema.Literals(Object.keys(unknownLedgers)) },
    ({ ledger: which }, { reached, setup }) =>
      withNodeServices(
        Effect.gen(function* () {
          reached(which);
          const rows = unknownLedgers[which] ?? [];
          const directory = yield* copyOfTemplate(setup);
          yield* onDatabase(
            directory,
            leftBehind(rows.filter((row) => row.name !== "tool_call_log")),
          );
          const before = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`delete from private_hosted_migrations`;
              for (const row of rows)
                yield* sql`insert into private_hosted_migrations (migration_id, name) values (${row.id}, ${row.name})`;
              return { rows: yield* ledger, tables: yield* tables };
            }),
          );
          const answer = yield* onDatabase(directory, attempt);
          expect(answer).toEqual(["UnsupportedHostedMigrationLedger"]);
          const after = yield* onDatabase(
            directory,
            Effect.gen(function* () {
              return { rows: yield* ledger, tables: yield* tables };
            }),
          );
          expect(after).toEqual(before);
        }),
      ),
    { runs: 20, mustReach: Object.keys(unknownLedgers), setup: template },
  ),
});
