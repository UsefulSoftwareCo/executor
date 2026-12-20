import { appsHostUiIcon, appsHostUiPages } from "@executor-js/apps-host/portable";
import { HostedExecutor } from "@executor-js/hosted-server";
import type { HostedAppsHostUi } from "@executor-js/hosted-server/app-ui";
import type { App, Executor } from "@executor-js/sdk/core";
import { Effect, Option } from "effect";

const withExecutor = <A, E, R>(
  app: App,
  todays: (app: App) => Effect.Effect<A, E, R>,
  view: (executor: Executor) => (app: App) => Effect.Effect<A, E, R>,
) =>
  Effect.flatMap(Effect.serviceOption(HostedExecutor), (sdk) =>
    Option.match(sdk, {
      onNone: () => todays(app),
      onSome: (executor) => Effect.flatMap(Effect.orDie(executor), (found) => view(found)(app)),
    }),
  );

export const cloudAppsHostUi: HostedAppsHostUi = {
  pages: (todays) => (app) =>
    withExecutor(app, todays, (executor) => appsHostUiPages(executor, todays)),
  icon: (todays) => (app) =>
    withExecutor(app, todays, (executor) => appsHostUiIcon(executor, todays)),
};
