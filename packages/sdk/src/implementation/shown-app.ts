import { Context, Effect, Schema } from "effect";
import { AppNotDeployed, isDeployed } from "../contracts/apps.ts";
import type { Executor } from "../contracts/executor.ts";
import { StorageError } from "../contracts/shared.ts";
import { VersionNotFound } from "../contracts/version.ts";

export const DescribedAppList: unique symbol = Symbol.for("@executor-js/apps-host/AppList");

const DeploymentsUnread = Context.Reference<(() => void) | undefined>(
  "apps-host/DeploymentsUnread",
  { defaultValue: () => undefined },
);

export const noteDeploymentsUnread = Effect.map(DeploymentsUnread, (note) => note?.());

export const withDeploymentsRead = <A, E, R>(list: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    let deploymentsUnread = false;
    return Effect.map(
      Effect.provideService(list, DeploymentsUnread, () => {
        deploymentsUnread = true;
      }),
      (apps) => ({ apps, deploymentsUnread }),
    );
  });

export const notDeployedOnlyIfRead = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    let deploymentsUnread = false;
    return Effect.provideService(work, DeploymentsUnread, () => {
      deploymentsUnread = true;
    }).pipe(
      Effect.catchIf(
        (error) =>
          deploymentsUnread &&
          (Schema.is(AppNotDeployed)(error) || Schema.is(VersionNotFound)(error)),
        () => Effect.fail(new StorageError()),
      ),
    );
  });

export const shownApp = (executor: Executor, input: Parameters<Executor["apps"]["get"]>[0]) =>
  Effect.gen(function* () {
    const app = yield* executor.apps.get(input);
    if (isDeployed(app) || !(DescribedAppList in executor)) return app;
    const { apps, deploymentsUnread } = yield* withDeploymentsRead(
      executor.apps.list({
        ids: [app.id],
        ...(input.owner === undefined ? {} : { owner: input.owner }),
      }),
    );
    if (deploymentsUnread) return yield* new StorageError();
    return apps.find((listed) => listed.id === app.id) ?? app;
  });
