import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { hostedAppsHostAccountRules } from "../src/apps-host-accounts.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";

export const startsAllowed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* migrateOrganizationRemovals;
  yield* sql`create table executor_apps (id text primary key, owner text not null)`;
  yield* sql`insert into executor_apps values
    ('app_live', 'organization:org_live'), ('app_removed', 'organization:org_removed')`;
  yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
    values ('org_removed', 'org_removed')`;
  const { mayStart } = hostedAppsHostAccountRules(sql);
  return {
    named: {
      live: yield* mayStart("app_live", "organization:org_live"),
      removed: yield* mayStart("app_removed", "organization:org_removed"),
      removedWithoutApp: yield* mayStart("app_gone", "organization:org_removed"),
    },
    unnamed: {
      live: yield* mayStart("app_live", null),
      removed: yield* mayStart("app_removed", null),
      unknown: yield* mayStart("app_gone", null),
    },
  };
}).pipe(Effect.provide(pgliteLayer()));
