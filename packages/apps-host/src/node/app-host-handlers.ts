import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { AppId, AppNotFound, StorageError } from "@executor-js/sdk/core";
import { AppHostApi } from "../contracts/app-host-api.ts";
import type { RecordsAccessDenied } from "../contracts/records-api.ts";
import type { AppSetup, AppsHostDashboard } from "./dashboard-view.ts";

export interface AppHostAccess<R = never> {
  readonly readable: (
    app: AppId,
  ) => Effect.Effect<void, RecordsAccessDenied | AppNotFound | StorageError, R>;
  readonly visible: (
    apps: ReadonlyArray<AppId>,
  ) => Effect.Effect<ReadonlySet<AppId>, RecordsAccessDenied | StorageError, R>;
}

const setupView = (setup: AppSetup) => ({
  app: setup.app,
  message: setup.message,
  settings: [...setup.settings],
});

export const appHostHandlers = <R = never>(
  dashboardOf: Effect.Effect<AppsHostDashboard, never, R>,
  access: AppHostAccess<R>,
  api: typeof AppHostApi = AppHostApi,
) =>
  HttpApiBuilder.group(api, "appHost", (handlers) =>
    handlers
      .handle("facts", ({ params }) =>
        Effect.gen(function* () {
          yield* access.readable(params.app);
          const dashboard = yield* dashboardOf;
          const facts = yield* dashboard.facts(params.app);
          return facts === undefined
            ? { format: "today" as const, deployedAt: null, needsSetup: null, databaseFull: null }
            : {
                format: facts.format,
                deployedAt: facts.deployedAt.toISOString(),
                needsSetup: facts.needsSetup === null ? null : setupView(facts.needsSetup),
                databaseFull:
                  facts.databaseFull === null
                    ? null
                    : { ...facts.databaseFull, at: facts.databaseFull.at.toISOString() },
                address: facts.address,
              };
        }),
      )
      .handle("platform", () => Effect.succeed({ appsPlatform: true as const }))
      .handle("setup", () =>
        Effect.gen(function* () {
          const dashboard = yield* dashboardOf;
          const waiting = yield* dashboard.setup;
          const shown = yield* access.visible(waiting.map((setup) => setup.app));
          return { apps: waiting.filter((setup) => shown.has(setup.app)).map(setupView) };
        }),
      ),
  );
