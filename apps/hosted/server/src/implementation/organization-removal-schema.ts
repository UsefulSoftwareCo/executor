import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const migrateOrganizationRemovals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists hosted_organization_removal (
    organization_id text primary key,
    instance_id text not null,
    status text not null default 'running' check (status in ('running', 'done')),
    started_at timestamptz not null default now(),
    finished_at timestamptz,
    logo text,
    check ((status = 'done') = (finished_at is not null))
  )`;
});

export const migrateOrganizationRemovalStates = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table hosted_organization_removal
    add column if not exists erase_at timestamptz,
    add column if not exists removed_by text,
    drop constraint if exists hosted_organization_removal_status_check,
    drop constraint if exists hosted_organization_removal_held_check,
    add constraint hosted_organization_removal_status_check
      check (status in ('held', 'erasing', 'running', 'done')),
    add constraint hosted_organization_removal_held_check
      check (status <> 'held' or erase_at is not null)`;
});
