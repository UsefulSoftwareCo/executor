import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import * as Migrator from "effect/sql/Migrator";
import {
  accountCheckKind,
  manyLinks,
  accountUseCall,
  accountEventLastAttempt,
  accountEventSequence,
  accountTables,
  accountUseCaller,
} from "./account-tables.ts";

const deployments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_deployments (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    owner text not null,
    build text not null,
    source_commit text,
    description jsonb not null,
    mcp_path text,
    tools jsonb not null,
    instructions text,
    skills jsonb not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_deployments_app on apps_host_deployments (app)`;
  yield* sql`create table apps_host_active (
    app text primary key references executor_apps(id) on delete cascade,
    deployment text not null references apps_host_deployments(id)
  )`;
});

const deploymentStatus = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments
    add column status text not null default 'active'
    check (status in ('pending', 'active', 'failed', 'superseded'))`;
  yield* sql`create index apps_host_deployments_pending on apps_host_deployments (app)
    where status = 'pending'`;
});

const formatClaims = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_formats (
    app text primary key references executor_apps(id) on delete cascade,
    format text not null check (format in ('today', 'apps-host')),
    claimed_at timestamp with time zone not null default now()
  )`;
});

const listingFreshness = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments
    add column tools_ttl_ms bigint,
    add column listed_at timestamp with time zone,
    add column refreshed_at timestamp with time zone`;
});

const setupState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments add column needs_setup jsonb`;
});

const approvals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_approvals (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    deployment text not null,
    tool text not null,
    input jsonb not null,
    caller jsonb not null,
    created_at timestamp with time zone not null default now(),
    expires_at timestamp with time zone not null,
    consumed_at timestamp with time zone
  )`;
});

const approvalIssuer = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column issuer text`,
);

const approvalRevision = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column revision text`,
);

const approvalOrigin = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column origin text`,
);

const questions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_questions (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    origin text not null,
    caller text not null,
    caller_user text not null,
    caller_organization text not null,
    resend jsonb,
    created_at timestamp with time zone not null default now(),
    expires_at timestamp with time zone not null
  )`;
  yield* sql`create index apps_host_questions_expires on apps_host_questions (expires_at)`;
});

const memberToolLists = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_list_contents (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    digest text not null,
    tools jsonb not null,
    instructions text,
    tool_count integer not null,
    bytes integer not null,
    created_at timestamp with time zone not null default now(),
    used_at timestamp with time zone not null default now(),
    primary key (deployment, digest)
  )`;
  yield* sql`create table apps_host_per_member (
    deployment text primary key references apps_host_deployments(id) on delete cascade,
    since timestamp with time zone not null default now()
  )`;
  yield* sql`create table apps_host_member_lists (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    member text not null,
    digest text not null,
    ttl_ms bigint,
    listed_at timestamp with time zone not null,
    refreshed_at timestamp with time zone,
    used_at timestamp with time zone not null default now(),
    primary key (deployment, member)
  )`;
});

const memberListLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_member_lists add column links text not null default ''`;
});

const memberListTotal = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_list_contents add column listed_total integer`;
});

const deployAttempts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_deploy_attempts (
    owner text not null,
    at_ms bigint not null
  )`;
  yield* sql`create index apps_host_deploy_attempts_owner
    on apps_host_deploy_attempts (owner, at_ms)`;
});

const icons = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_icons (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    hash text not null,
    mime text not null,
    bytes bytea not null,
    app_position integer,
    primary key (deployment, hash)
  )`;
  yield* sql`create index apps_host_icons_hash on apps_host_icons (hash)`;
});

const listUnavailable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_list_contents add column unavailable jsonb`;
  yield* sql`alter table apps_host_deployments add column unavailable jsonb`;
});

const linksOutliveAccounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_links
    drop constraint apps_host_account_links_account_fkey`;
  yield* sql`alter table apps_host_account_links add column label text, add column external_id text`;
  yield* sql`update apps_host_account_links l set label = a.label
    from executor_accounts a where a.id = l.account`;
  yield* sql`update apps_host_account_links l set external_id = c.info ->> 'externalId'
    from apps_host_account_checks c where c.app = l.app and c.account = l.account`;
});

const mcpGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_mcp_grants (
    grant_id text primary key,
    app text not null,
    slug text not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_mcp_grants_app on apps_host_mcp_grants (app)`;
});

const iconTheme = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_icons
    add column app_theme text check (app_theme in ('light', 'dark'))`;
});

const migrateAppsHostTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists apps_host_migrations (
    migration_id integer primary key,
    created_at timestamp with time zone not null default now(),
    name text not null
  )`;
  yield* Migrator.make({})({
    table: "apps_host_migrations",
    loader: Migrator.fromRecord({
      "1_deployments": deployments,
      "2_deployment_status": deploymentStatus,
      "4_format_claims": formatClaims,
      "5_listing_freshness": listingFreshness,
      "6_setup_state": setupState,
      "7_approvals": approvals,
      "8_questions": questions,
      "9_approval_issuer": approvalIssuer,
      "10_approval_origin": approvalOrigin,
      "11_accounts": accountTables,
      "12_account_use_caller": accountUseCaller,
      "13_account_event_last_attempt": accountEventLastAttempt,
      "14_member_tool_lists": memberToolLists,
      "15_member_list_links": memberListLinks,
      "16_member_list_total": memberListTotal,
      "17_account_check_kind": accountCheckKind,
      "18_many_links": manyLinks,
      "19_list_unavailable": listUnavailable,
      "20_account_use_call": accountUseCall,
      "21_icons": icons,
      "22_account_event_sequence": accountEventSequence,
      "23_links_outlive_accounts": linksOutliveAccounts,
      "24_mcp_grants": mcpGrants,
      "25_deploy_attempts": deployAttempts,
      "26_icon_theme": iconTheme,
      "27_approval_revision": approvalRevision,
    }),
  });
});

export const appsHostMigrationLockTimeout = "5s";

export const migrateAppsHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.onDialectOrElse({
        pg: () => sql`select set_config('lock_timeout', ${appsHostMigrationLockTimeout}, true)`,
        orElse: () => Effect.void,
      });
      yield* migrateAppsHostTables;
    }),
  );
});
