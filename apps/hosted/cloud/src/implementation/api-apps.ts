import {
  appHostHandlers,
  appsHostDashboard,
  viewAsExecutor,
} from "@executor-js/apps-host/portable";
import { AppHostApi } from "@executor-js/apps-host/contracts/app-host-api";
import {
  HostedAppsHostApi,
  hostedAppHostAccess,
  hostedOrganizationRequests,
} from "@executor-js/hosted-server/apps-host";
import { HostedExecutor, type LazyHostedApiDocument } from "@executor-js/hosted-server";
import { CurrentOrganization } from "@executor-js/hosted-server/organization";
import { CurrentActor, requestRejections } from "@executor-js/sdk/core";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { Effect, Layer, Option } from "effect";
import { HttpApiBuilder, type HttpApi, type HttpApiGroup } from "effect/http-api";
import { cloudAppsHostDashboardRoute } from "../infrastructure/cloud-apps-accounts.ts";
import { withAccount } from "../infrastructure/product-services-apps.ts";
import { cloudAppsRecords } from "../infrastructure/cloud-apps-records.ts";
import { cloudApi as todaysCloudApi } from "./api.today.ts";

const dashboardCaller = Effect.gen(function* () {
  const organization = yield* Effect.serviceOption(CurrentOrganization);
  const user = yield* CurrentActor;
  if (Option.isNone(organization) || user === undefined)
    return yield* Effect.die(
      new Error("A new-format app was used from the dashboard without a signed-in member."),
    );
  const caller = {
    user: { id: user },
    organization: { id: organization.value.organization },
    role: organization.value.role,
  };
  const database = yield* Effect.serviceOption(GroupDatabase);
  if (Option.isNone(database)) return caller;
  return yield* database.value.pipe(
    Effect.flatMap((sql) => withAccount(sql, caller)),
    Effect.orElseSucceed(() => caller),
  );
});

export const appsHostDashboardView = Layer.effect(
  HostedExecutor,
  Effect.map(HostedExecutor, (sdk) =>
    sdk.pipe(
      Effect.map((executor) =>
        viewAsExecutor(appsHostDashboard(executor, { caller: dashboardCaller }).view(executor)),
      ),
    ),
  ),
);

export const withAppsHostDashboardView = <A, E, R>(handler: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sdk = yield* HostedExecutor;
    return yield* handler.pipe(
      Effect.provideService(
        HostedExecutor,
        sdk.pipe(
          Effect.map((executor) =>
            viewAsExecutor(appsHostDashboard(executor, { caller: dashboardCaller }).view(executor)),
          ),
        ),
      ),
    );
  });

type HostedAppsHostGroups =
  typeof HostedAppsHostApi extends HttpApi.HttpApi<infer Id, infer Groups>
    ? HttpApiGroup.ToService<Id, Groups>
    : never;

const cloudAppsHostApi = HttpApiBuilder.layer(HostedAppsHostApi).pipe(
  Layer.provide(
    appHostHandlers<HostedExecutor | CurrentOrganization | GroupDatabase>(
      Effect.flatten(HostedExecutor).pipe(
        Effect.orDie,
        Effect.map((executor) => appsHostDashboard(executor, { caller: dashboardCaller })),
      ),
      hostedAppHostAccess,
      HostedAppsHostApi as unknown as typeof AppHostApi,
    ) as unknown as Layer.Layer<HostedAppsHostGroups>,
  ),
  Layer.provide(hostedOrganizationRequests.layer),
  Layer.provide(requestRejections),
);

export const cloudApi = (document: LazyHostedApiDocument, build: string) =>
  Layer.mergeAll(
    todaysCloudApi(document, build).pipe(Layer.provide(appsHostDashboardView)),
    cloudAppsHostDashboardRoute,
    cloudAppsRecords,
    cloudAppsHostApi,
  );
