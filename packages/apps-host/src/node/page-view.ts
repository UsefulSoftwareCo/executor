import { Effect, Option } from "effect";
import { HttpServerResponse } from "effect/http";
import type { App, Executor, PlainApp } from "@executor-js/sdk/core";
import { appsHostPlane } from "./executor.ts";
import { cacheHeader, contentType } from "./page-serve.ts";

export interface UiPages {
  readonly main: boolean;
  readonly menuBar: boolean;
  readonly icon: boolean;
}

type Found =
  | { readonly kind: "today" }
  | { readonly kind: "none" }
  | {
      readonly kind: "page";
      readonly build: string;
      readonly page: { readonly menubar: boolean; readonly icon: string | null };
    };

const pageOf = (executor: Executor, app: App): Effect.Effect<Found> =>
  Effect.gen(function* () {
    const plane = appsHostPlane(executor);
    if (plane === undefined) return { kind: "today" } as const;
    if (app.activeVersion !== null && app.accounts === undefined) return { kind: "today" } as const;
    const deployment = yield* plane.active(app.id).pipe(Effect.orElseSucceed(() => undefined));
    if (deployment === undefined) return { kind: "today" } as const;
    if (plane.pages === undefined) return { kind: "none" } as const;
    const manifest = yield* plane.pages.store
      .manifest(app.id, deployment.build)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.isNone(manifest)
      ? ({ kind: "none" } as const)
      : ({ kind: "page", build: deployment.build, page: manifest.value } as const);
  });

const noPages: UiPages = { main: false, menuBar: false, icon: false };

const todaysApp = ({ hostDeployment: _hostDeployment, ...app }: App): PlainApp => app;

export const appsHostUiPages =
  <E, R>(executor: Executor, todays: (app: PlainApp) => Effect.Effect<UiPages, E, R>) =>
  (app: App): Effect.Effect<UiPages, E, R> =>
    Effect.flatMap(pageOf(executor, app), (found) =>
      found.kind === "today"
        ? todays(todaysApp(app))
        : Effect.succeed(
            found.kind === "none"
              ? noPages
              : { main: true, menuBar: found.page.menubar, icon: found.page.icon !== null },
          ),
    );

export const appsHostUiIcon =
  <E, R>(
    executor: Executor,
    todays: (app: PlainApp) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
  (app: App): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> =>
    Effect.flatMap(pageOf(executor, app), (found) => {
      if (found.kind === "today") return todays(todaysApp(app));
      if (found.kind === "none") return Effect.succeed(HttpServerResponse.empty({ status: 404 }));
      const { build, page } = found;
      const store = appsHostPlane(executor)?.pages?.store;
      if (page.icon === null || store === undefined)
        return Effect.succeed(HttpServerResponse.empty({ status: 404 }));
      const icon = page.icon;
      return store.read(app.id, build, icon).pipe(
        Effect.orElseSucceed(() => Option.none<Uint8Array>()),
        Effect.map((bytes) =>
          Option.isNone(bytes)
            ? HttpServerResponse.empty({ status: 404 })
            : HttpServerResponse.uint8Array(bytes.value, {
                contentType: contentType(icon),
                headers: {
                  "cache-control": cacheHeader("revalidate", false),
                  "x-content-type-options": "nosniff",
                  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
                },
              }),
        ),
      );
    });
