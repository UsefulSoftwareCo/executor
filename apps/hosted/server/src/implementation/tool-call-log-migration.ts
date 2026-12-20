import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migrateToolCallLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists hosted_tool_calls (
    id text primary key,
    organization_id text not null references organization(id) on delete cascade,
    user_id text references "user"(id) on delete set null,
    user_name text,
    source text not null check (source in ('agent', 'api-key', 'dashboard', 'schedule', 'webhook', 'workflow')),
    source_id text,
    source_name text,
    connection_id text,
    connection_name text,
    session_id text,
    run_id text,
    app_id text not null,
    app_name text not null,
    version_id text,
    tool text,
    kind text check (kind in ('query', 'mutation')),
    status text not null check (status in ('awaiting-approval', 'succeeded', 'failed', 'denied', 'expired')),
    error_type text,
    status_code integer,
    approval_id text,
    approval_expires_at timestamptz,
    decided_by text references "user"(id) on delete set null,
    decided_by_name text,
    decided_at timestamptz,
    started_at timestamptz not null,
    duration_ms integer,
    trace_id text,
    check ((approval_id is null) = (approval_expires_at is null))
  )`;
  yield* sql`create index if not exists hosted_tool_calls_organization_started
    on hosted_tool_calls (organization_id, started_at desc)`;
  yield* sql`create index if not exists hosted_tool_calls_user_started
    on hosted_tool_calls (user_id, started_at desc) where user_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_tool_started
    on hosted_tool_calls (organization_id, app_id, tool, started_at desc)`;
  yield* sql`create index if not exists hosted_tool_calls_source_started
    on hosted_tool_calls (organization_id, source_id, started_at desc) where source_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_connection_started
    on hosted_tool_calls (organization_id, connection_id, started_at desc) where connection_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_run
    on hosted_tool_calls (organization_id, run_id) where run_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_session_started
    on hosted_tool_calls (organization_id, session_id, started_at desc) where session_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_approval
    on hosted_tool_calls (organization_id, approval_id) where approval_id is not null`;
  yield* sql`create index if not exists hosted_tool_calls_awaiting
    on hosted_tool_calls (approval_expires_at) where status = 'awaiting-approval'`;
  yield* sql`create index if not exists hosted_tool_calls_decided_by
    on hosted_tool_calls (decided_by) where decided_by is not null`;
  yield* sql`create index if not exists hosted_tool_calls_started
    on hosted_tool_calls (started_at)`;
  yield* sql`create table if not exists hosted_tool_call_accounts (
    call_id text not null references hosted_tool_calls(id) on delete cascade,
    account_id text not null,
    account_name text not null,
    shared boolean not null,
    owner_id text,
    primary key (call_id, account_id),
    check (shared = (owner_id is null))
  )`;
});
