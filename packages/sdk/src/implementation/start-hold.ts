import { Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { AccountId, VersionId, type AppId } from "../contracts/shared.ts";

const Held = Schema.Tuple([
  Schema.Struct({
    app: Schema.Boolean,
    activeVersion: Schema.NullOr(VersionId),
    accounts: Schema.Array(AccountId),
  }),
]);

const turn = (app: AppId) => `executor-app-starts:${app}`;

// external: FOR SHARE locks on a row overlap, and Postgres lets a later one overtake a write that
// waits for them. Its advisory locks keep the order they were asked for. So a deploy, activation or
// removal takes this one, before any other lock, and goes before the starts that come after it.
export const makeChangeTurn = (sql: SqlClient.SqlClient) => (app: AppId) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${turn(app)}, 0))`;

// external: Postgres makes writes of these rows wait for a FOR SHARE lock, and makes the lock wait
// for them and read what they left.
export const makeStartHold =
  (sql: SqlClient.SqlClient) => (app: AppId, accounts: ReadonlyArray<AccountId>) =>
    sql`with turn as materialized (
        select pg_advisory_xact_lock_shared(hashtextextended(${turn(app)}, 0))
      ), app as materialized (
        select active_deployment from executor_apps
        where (select count(*) from turn) > 0 and id = ${app} for share
      ), accounts as materialized (
        select id from executor_accounts
        where (select count(*) from app) > 0 and ${accounts.length === 0 ? sql`false` : sql.in("id", accounts)}
        order by id for share
      )
      select exists (select from app) as "app",
        (select active_deployment from app) as "activeVersion",
        (select coalesce(json_agg(id), '[]'::json) from accounts) as "accounts"`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Held)),
      Effect.map(([held]) => held),
    );
