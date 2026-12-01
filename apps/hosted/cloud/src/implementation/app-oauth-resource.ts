import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const appServedByAppHost = (slug: string, caller: string | undefined) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly anywhere: boolean; readonly to_caller: boolean }>`select
        exists (select 1 from executor_apps a join apps_host_active h on h.app = a.id
          where a.slug = ${slug} and a.active_deployment is null) as anywhere,
        exists (select 1 from executor_apps a join apps_host_active h on h.app = a.id
          join member m on a.owner = 'organization:' || m."organizationId"
          where a.slug = ${slug} and a.active_deployment is null
          and m."userId" = ${caller ?? null}) as to_caller`;
    return { anywhere: rows[0]?.anywhere === true, toCaller: rows[0]?.to_caller === true };
  }).pipe(Effect.withSpan("auth.app_oauth_resource"));
