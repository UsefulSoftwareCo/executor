import { organizationPresent } from "@executor-js/hosted-server";
import type { appAddresses } from "@executor-js/hosted-server/app-ui";
import { Effect, type Option } from "effect";
import type { SqlClient } from "effect/sql";

type HostAddress = Option.Option.Value<ReturnType<ReturnType<typeof appAddresses>["fromHost"]>>;

export const appFormat = (sql: SqlClient.SqlClient, target: HostAddress) => {
  const find = target.find;
  return sql<{
    readonly today: boolean;
    readonly hosted: boolean;
  }>`select a.active_deployment is not null as today,
      exists (select 1 from apps_host_active h where h.app = a.id) as hosted
    from executor_apps a
    join organization o on a.owner = o.id or a.owner = 'organization:' || o.id
    where ${"slug" in find ? sql`a.slug = ${find.slug}` : sql`a.id = ${find.ids[0]}`}
      and ${organizationPresent(sql, sql`o.id`)}
    ${"slug" in target ? sql`and o.slug = ${target.slug}` : sql``}`.pipe(
    Effect.map(([row]) =>
      row?.hosted === true ? "apps-host" : row?.today === true ? "today" : null,
    ),
  );
};
