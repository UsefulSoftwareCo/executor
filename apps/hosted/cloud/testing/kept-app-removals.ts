import { withRemovals } from "@executor-js/apps-host/account-capabilities";
import { withoutAccountsRoute } from "@executor-js/apps-host/portable";
import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
  OrganizationId,
  organizationOwner,
} from "@executor-js/hosted-server";
import { Effect } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import type { OrganizationErase } from "../src/contracts/organization-erase.ts";
import {
  beginKeeping,
  holdKeeping,
  keepingRemovedData,
} from "../src/implementation/kept-app-removals.ts";
import { askedToSetAside, emptyBuckets, purged } from "./held-host-data.ts";

export interface AskedToRemove {
  readonly app: "app_deleted-organization" | "app_living-organization" | "app_given-back";
  readonly body: { readonly restorePoint?: string | null };
  readonly mode: OrganizationErase;
  readonly stopped?: boolean;
}

const givenBack = "app_given-back";

const deletedAndLiving = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* migrateOrganizationRemovals;
  yield* migrateOrganizationRemovalStates;
  yield* sql`truncate executor_apps, hosted_organization_removal cascade`;
  for (const [id, organization] of [
    ["app_deleted-organization", "org_gone"],
    ["app_living-organization", "org_other"],
  ] as const)
    yield* sql`insert into executor_apps ${sql.insert({
      id,
      code: `code_${id}`,
      repository: null,
      owner: organizationOwner(OrganizationId.make(organization)),
      name: id,
      slug: id,
      active_deployment: null,
      copied_from: null,
      created_at: new Date(0),
    })}`;
  yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
      values ('org_gone', 'run')`;
  return sql;
});

const controlSide = (sql: SqlClient.SqlClient, mode: OrganizationErase, stopped: boolean) => {
  const counted = { begun: 0 };
  const removals = keepingRemovedData(
    sql,
    mode,
    {
      isOn: Effect.succeed(stopped),
      hasKeptHost: (app) => Effect.succeed(app === givenBack),
    },
    {
      begin: () =>
        Effect.sync(() => {
          counted.begun += 1;
          return { keep: false };
        }),
      finish: () => Effect.void,
      late: () => Effect.void,
    },
  );
  const handle = HttpEffect.toWebHandler(
    Effect.map(
      removals === undefined ? withoutAccountsRoute : withRemovals(removals, withoutAccountsRoute),
      (answer) => answer ?? HttpServerResponse.empty({ status: 404 }),
    ),
  );
  return { counted, handle: (request: Request) => handle(request) };
};

export const purgedByAnOlderHost = (mode: OrganizationErase, stopped = false) =>
  Effect.gen(function* () {
    const { handle } = controlSide(yield* deletedAndLiving, mode, stopped);
    return yield* purged({
      app: "app_deleted-organization",
      kept: true,
      begin: handle,
    });
  });

export const setAsideByAHost = (
  mode: OrganizationErase,
  stopped: boolean,
  app: AskedToRemove["app"] = "app_deleted-organization",
) =>
  Effect.gen(function* () {
    const { handle } = controlSide(yield* deletedAndLiving, mode, stopped);
    return yield* askedToSetAside(app, (buckets) => holdKeeping(buckets, app, handle));
  });

export const answersToRemovals = (asked: ReadonlyArray<AskedToRemove>) =>
  Effect.gen(function* () {
    const sql = yield* deletedAndLiving;
    return yield* Effect.forEach(asked, ({ app, body, mode, stopped = false }) =>
      Effect.gen(function* () {
        const { buckets, held } = emptyBuckets();
        const { counted, handle } = controlSide(sql, mode, stopped);
        const response = yield* Effect.promise(() =>
          beginKeeping(
            buckets,
            app,
            new Request(`https://control.internal/apps/${app}/removal/begin`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
            handle,
          ),
        );
        const answer: unknown = response.ok ? yield* Effect.promise(() => response.json()) : null;
        return {
          status: response.status,
          answer,
          begun: counted.begun,
          held: held(),
        };
      }),
    );
  });
