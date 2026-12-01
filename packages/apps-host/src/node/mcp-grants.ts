import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const appServedForOAuth = (slug: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`select 1 from executor_apps a join apps_host_active h on h.app = a.id
      where a.slug = ${slug} and a.active_deployment is null limit 1`,
  ).pipe(Effect.map((rows) => rows.length > 0));

export const bindAppGrant = (input: {
  readonly grant: string;
  readonly slug: string;
  readonly owner: string;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`insert into apps_host_mcp_grants (grant_id, app, slug)
      select ${input.grant}, a.id, a.slug from executor_apps a
        join apps_host_active h on h.app = a.id
        where a.slug = ${input.slug} and a.owner = ${input.owner} and a.active_deployment is null
      returning grant_id`,
  ).pipe(Effect.map((rows) => rows.length === 1));

export const appGrant = (grant: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly slug: string; readonly live: boolean }>`select g.slug,
        coalesce(a.slug = g.slug, false) as live
      from apps_host_mcp_grants g left join executor_apps a on a.id = g.app
      where g.grant_id = ${grant}`,
  ).pipe(
    Effect.map((rows) =>
      rows[0] === undefined ? undefined : { app: rows[0].slug, live: rows[0].live },
    ),
  );
