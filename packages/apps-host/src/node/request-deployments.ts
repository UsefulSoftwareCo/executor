import { Context, Effect } from "effect";
import type { NativeApp } from "@executor-js/mcp";
import type { ActiveDeployment, ActiveId } from "./storage.ts";

export const RequestDeployments = Context.Reference<
  Map<string, ActiveDeployment | undefined> | undefined
>("apps-host/RequestDeployments", { defaultValue: () => undefined });

export interface RequestListing {
  readonly ids: Map<string, string | undefined>;
  readonly owned: Map<string, ReadonlyArray<ActiveId>>;
}

export const RequestListedIds = Context.Reference<RequestListing | undefined>(
  "apps-host/RequestListedIds",
  { defaultValue: () => undefined },
);

export interface RequestPageToolsState {
  declared?: Effect.Effect<ReadonlyArray<NativeApp>, Error> | undefined;
}

export const RequestPageTools = Context.Reference<RequestPageToolsState | undefined>(
  "apps-host/RequestPageTools",
  { defaultValue: () => undefined },
);

export const OnlyKeptListings = Context.Reference<boolean>("apps-host/OnlyKeptListings", {
  defaultValue: () => false,
});

export const withRequestLookups = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() =>
    effect.pipe(
      Effect.provideService(RequestDeployments, new Map<string, ActiveDeployment | undefined>()),
      Effect.provideService(RequestListedIds, { ids: new Map(), owned: new Map() }),
      Effect.provideService(RequestPageTools, {}),
    ),
  );

export const withRequestLookupsUnlessScoped = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(RequestDeployments, (outer) =>
    outer === undefined ? withRequestLookups(effect) : effect,
  );

export const activeForRequest = <E>(
  apps: ReadonlyArray<string>,
  read: (apps: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<ActiveDeployment>, E>,
): Effect.Effect<ReadonlyArray<ActiveDeployment>, E> =>
  Effect.flatMap(RequestDeployments, (looked) => {
    if (looked === undefined) return read(apps);
    const known = () =>
      apps.flatMap((app) => {
        const deployment = looked.get(app);
        return deployment === undefined ? [] : [deployment];
      });
    const missing = apps.filter((app) => !looked.has(app));
    if (missing.length === 0) return Effect.succeed(known());
    return Effect.map(read(missing), (rows) => {
      for (const app of missing) looked.set(app, undefined);
      for (const row of rows) looked.set(row.app, row);
      return known();
    });
  });
