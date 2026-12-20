import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const accountTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_account_links (
    app text not null references executor_apps(id) on delete cascade,
    name text not null,
    owner_kind text not null check (owner_kind in ('user', 'app')),
    user_id text,
    account text not null references executor_accounts(id) on delete cascade,
    linked_by text,
    state text not null default 'linked' check (state in ('linked', 'unlinking')),
    unlinking_since timestamp with time zone,
    created_at timestamp with time zone not null default now(),
    check ((owner_kind = 'user') = (user_id is not null))
  )`;
  yield* sql`create unique index apps_host_account_links_owner
    on apps_host_account_links (app, name, coalesce(user_id, '')) where state = 'linked'`;
  yield* sql`create index apps_host_account_links_account on apps_host_account_links (account, app)`;
  yield* sql`create table apps_host_account_checks (
    app text not null references executor_apps(id) on delete cascade,
    account text not null references executor_accounts(id) on delete cascade,
    generation integer not null,
    status text not null check (status in ('ok', 'rejected')),
    renewed_hash text,
    message text,
    checked_at timestamp with time zone not null default now(),
    health text check (health in ('ok', 'failed')),
    health_message text,
    info jsonb,
    health_checked_at timestamp with time zone,
    primary key (app, account)
  )`;
  yield* sql`create table apps_host_account_uses (
    app text not null references executor_apps(id) on delete cascade,
    account text not null references executor_accounts(id) on delete cascade,
    claimed_caller text not null,
    uses bigint not null,
    last_at timestamp with time zone not null,
    primary key (app, account, claimed_caller)
  )`;
  yield* sql`create table apps_host_account_events (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    kind text not null check (kind in ('linked', 'unlinking')),
    cause text not null check (cause in ('link', 'deploy', 'unlink', 'removed')),
    name text not null,
    owner_kind text not null,
    user_id text,
    account text not null,
    label text not null,
    external_id text,
    state text not null check (state in ('pending', 'delivered', 'failed')),
    attempts integer not null default 0,
    delivering_since timestamp with time zone,
    next_at timestamp with time zone not null,
    last_error text,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_account_events_due on apps_host_account_events (state, next_at)`;
  yield* sql`create table apps_host_link_returns (
    connection text primary key,
    app text not null references executor_apps(id) on delete cascade,
    return_to text not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create table apps_host_connection_starts (
    connection text primary key,
    app text not null references executor_apps(id) on delete cascade,
    started_by text not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_connection_starts_by
    on apps_host_connection_starts (app, started_by, created_at)`;
  yield* sql`create table apps_host_settings (
    app text not null references executor_apps(id) on delete cascade,
    name text not null,
    value bytea not null,
    kind text not null check (kind in ('text', 'secret', 'generated')),
    updated_by text,
    updated_at timestamp with time zone not null default now(),
    primary key (app, name)
  )`;
});

export const accountUseCaller = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_uses
    add column host_caller text not null default ''`;
  yield* sql`alter table apps_host_account_uses drop constraint apps_host_account_uses_pkey`;
  yield* sql`alter table apps_host_account_uses
    add primary key (app, account, claimed_caller, host_caller)`;
});

export const accountEventLastAttempt = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_events
    add column last_attempt_at timestamp with time zone`;
});

export const accountCheckKind = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_checks add column health_kind text
    check (health_kind in ('unauthorized', 'forbidden', 'rate_limited', 'unavailable', 'rejected', 'unverified'))`;
});

export const manyLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`drop index apps_host_account_links_owner`;
  yield* sql`create unique index apps_host_account_links_owner
    on apps_host_account_links (app, name, coalesce(user_id, ''), account) where state = 'linked'`;
});

export const accountUseCall = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_uses
    add column host_call text not null default ''`;
  yield* sql`alter table apps_host_account_uses
    add column pinned_by text not null default ''`;
  yield* sql`alter table apps_host_account_uses drop constraint apps_host_account_uses_pkey`;
  yield* sql`alter table apps_host_account_uses
    add primary key (app, account, claimed_caller, host_caller, host_call, pinned_by)`;
});

export const accountEventSequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_events
    add column seq bigint generated always as identity`;
});
