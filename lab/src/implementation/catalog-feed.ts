import { Effect, type Scope } from "effect";
import type { JourneyStepFailed } from "../contracts/journey.ts";
import { fixedAnswer, type StandInExchange, startFixedServer } from "./fixed-server.ts";

export interface CatalogApp {
  readonly id: string;
  readonly package: string;
  readonly name: string;
  readonly description: string;
  readonly category?: string;
  readonly auth?: ReadonlyArray<{
    readonly method: string;
    readonly kind: "secrets" | "oauth2";
    readonly label?: string;
  }>;
  readonly files: Readonly<Record<string, string>>;
}

export interface CatalogFeedStandIn {
  readonly url: string;
  readonly publish: (apps: ReadonlyArray<CatalogApp>) => Effect.Effect<void>;
  readonly exchanges: Effect.Effect<ReadonlyArray<StandInExchange>>;
}

export const catalogIndexPath = "/index.json";
export const catalogSourcePath = (id: string) => `/apps/${encodeURIComponent(id)}.json`;

export const catalogFeedOf = (apps: ReadonlyArray<CatalogApp>) => ({
  version: 1,
  apps: apps.map(({ files: _files, auth, ...entry }) => ({
    ...entry,
    auth: auth ?? [],
    icons: [],
    source: catalogSourcePath(entry.id).slice(1),
  })),
});

export const catalogSourceOf = (app: CatalogApp) => ({
  package: app.package,
  files: Object.entries(app.files).map(([path, content]) => ({ path, content })),
});

export const startCatalogFeed: Effect.Effect<CatalogFeedStandIn, JourneyStepFailed, Scope.Scope> =
  Effect.gen(function* () {
    const server = yield* startFixedServer(
      { [catalogIndexPath]: catalogFeedOf([]) },
      {
        name: "catalog",
        methods: ["GET", "HEAD"],
        otherwise: fixedAnswer(404, { error: "not in this catalog" }),
      },
    );
    return {
      url: `${server.url}${catalogIndexPath}`,
      exchanges: server.exchanges,
      publish: (apps: ReadonlyArray<CatalogApp>) =>
        Effect.gen(function* () {
          for (const app of apps)
            yield* server.answer(catalogSourcePath(app.id), catalogSourceOf(app));
          yield* server.answer(catalogIndexPath, catalogFeedOf(apps));
        }),
    };
  });
