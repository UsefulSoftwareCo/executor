import { recordUnclassifiedRefusals, requestServices } from "@executor-js/hosted-server";
import { previewActivity } from "./infrastructure/preview-activity.ts";
import { previewLifetime } from "./infrastructure/test-stage-expiry.ts";
import {
  appSessionCookie,
  hostedAppUi,
  appAddresses,
  CurrentAppAddressReadForOneRequest,
} from "@executor-js/hosted-server/app-ui";
import { routeOrganization } from "@executor-js/hosted-server/organization";
import { appPrivateHeaders, appSignInCallbackPath } from "apps/ui/auth";
import { AppUiApi, appIconRoute, appMenuBarRoute } from "apps/ui/contracts";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Cloudflare from "alchemy/Cloudflare";
import { Config, Effect, Layer, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpRouter, HttpServer, HttpServerError, HttpServerResponse } from "effect/http";
import { cloudAppUiBase, cloudAppUiPort, cloudAppUiRoute } from "./contracts/app-ui.ts";
import {
  toRequestHttpEffect,
  recordRequestRejections,
  requestTiming,
} from "@executor-js/telemetry/http";
import { requestBodyLimits, withRequestBodyLimit } from "@executor-js/utils/request-body";
import { recordClientNetwork } from "./implementation/client-network.ts";
import { cloudSentry } from "./implementation/error-reporting.ts";
import { cloudAnalytics } from "./implementation/product-analytics.ts";
import { postHogBindings } from "./infrastructure/posthog.ts";
import { cloudAppSessions } from "./infrastructure/app-sessions.ts";
import { cloudAuthDatabase } from "./infrastructure/auth-database.ts";
import { cloudServingProduct } from "./infrastructure/serving-product.ts";
import { sentryBindings } from "./infrastructure/sentry.ts";
import { cloudHosts } from "./infrastructure/stage.ts";
import { appDataSupervisors } from "./infrastructure/app-data.ts";
import { Api } from "./infrastructure/api-worker.ts";
import {
  cloudObservability,
  cloudTelemetry,
  sampledCloudObservability,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";

import { frontsBuildAppsPlatform } from "./infrastructure/apps-platform-setting.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { servedRequest } from "./infrastructure/served-request.ts";
import { refuseRetiredTestAddresses } from "./infrastructure/retired-test-addresses.ts";
import { sendPlainHttpToHttps } from "./infrastructure/secure-app-addresses.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import {
  namedOrganizationRequests,
  organizationRouteLive,
} from "./infrastructure/organization-route.ts";
import { namedOrganizationsLive } from "./infrastructure/named-organizations.ts";

export const appPagesRuntime = Effect.gen(function* () {
  const reportErrors = yield* cloudSentry;
  const analytics = yield* cloudAnalytics;
  const appSessions = yield* cloudAppSessions;
  const executor = yield* cloudServingProduct(yield* appDataSupervisors);
  const base = yield* cloudAppUiBase.pipe(Effect.orDie);
  const appUi = hostedAppUi(
    appAddresses((yield* cloudHosts.pipe(Effect.orDie)).browser, base, { flat: true }),
  );
  const services = requestServices(Layer.mergeAll(appSessions, executor));
  const byOrganization = HttpRouter.middleware()((handler) =>
    Effect.gen(function* () {
      const read = yield* appUi.address.read;
      if (read === undefined) return yield* handler;
      const routed = yield* routeOrganization(read.organization.id);
      if (routed !== undefined) return routed;
      return yield* handler.pipe(Effect.provideService(CurrentAppAddressReadForOneRequest, read));
    }),
  );
  const served = byOrganization.combine(services);
  const notFound = HttpServerResponse.empty({ status: 404 });
  const protectedRoutes = Layer.mergeAll(
    HttpRouter.add("GET", appSignInCallbackPath, appUi.callback),
    HttpRouter.add("GET", "/_executor/assets/:version/*", appUi.asset),
    HttpRouter.add("GET", "/_executor/version", appUi.versions),
    HttpRouter.add("GET", appMenuBarRoute, appUi.menuBar),
    HttpRouter.add("GET", appIconRoute, appUi.icon),
    HttpRouter.add("POST", "/_executor/api/telemetry/traces", appUi.telemetry("traces")),
    HttpRouter.add("POST", "/_executor/api/telemetry/logs", appUi.telemetry("logs")),
    HttpRouter.add("GET", "*", appUi.page),
  ).pipe(Layer.provide(served.layer));
  const routes = Layer.mergeAll(
    protectedRoutes,
    HttpApiBuilder.layer(AppUiApi).pipe(
      Layer.provide(appUi.calls),
      Layer.provide(appUi.sessionAccess.combine(served).layer),
    ),
    Layer.mergeAll(
      HttpRouter.add("GET", "/_executor/*", notFound),
      HttpRouter.add("GET", "/api/*", notFound),
      HttpRouter.add("GET", "/mcp/*", notFound),
      HttpRouter.add("GET", "/.well-known/*", notFound),
    ).pipe(Layer.provide(served.layer)),
  ).pipe(Layer.provide(appUi.originAccess.layer));
  const handle = yield* routes.pipe(
    Layer.provide(HttpServer.layerServices),
    toRequestHttpEffect,
    Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
  );
  const lifetime = yield* previewLifetime;
  const activity = yield* previewActivity;
  const namedRequests = yield* namedOrganizationRequests;
  return {
    fetch: handle.pipe(
      withRequestBodyLimit(requestBodyLimits.appInput),
      Effect.catchIf(
        (error): error is HttpServerError.HttpServerError =>
          HttpServerError.isHttpServerError(error) && error.reason._tag === "RouteNotFound",
        () =>
          Effect.gen(function* () {
            const read = yield* appUi.address.read.pipe(
              Effect.provide(Layer.mergeAll(appSessions, executor)),
            );
            const routed =
              read === undefined ? undefined : yield* routeOrganization(read.organization.id);
            return routed ?? HttpServerResponse.empty({ status: 404, headers: appPrivateHeaders });
          }),
      ),
      analytics.wrap,
      recordRequestRejections,
      reportErrors,
      Effect.catch((error) =>
        HttpServerError.isHttpServerError(error)
          ? Effect.fail(error)
          : Effect.succeed(HttpServerResponse.empty({ status: 500, headers: appPrivateHeaders })),
      ),
      requestTiming,
      recordClientNetwork,
      recordUnclassifiedRefusals,
      activity.http(
        (request) => base !== undefined && Object.hasOwn(request.cookies, appSessionCookie(base)),
      ),
      lifetime.http,
      servedRequest,
      namedRequests,
      sendPlainHttpToHttps(base),
      refuseRetiredTestAddresses(base),
    ),
  };
}).pipe(
  Effect.provide(
    Layer.mergeAll(
      cloudAuthDatabase,
      cloudTelemetry,
      organizationRouteLive("app-pages").pipe(Layer.provideMerge(namedOrganizationsLive)),
    ),
  ),
);

export const appPagesProps = (worker: "app-pages" | "app-pages-apps") =>
  Effect.gen(function* () {
    const id = worker === "app-pages" ? "AppPages" : "AppPagesApps";
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    const { dev } = yield* AlchemyContext;
    const base = yield* cloudAppUiBase.pipe(Effect.orDie);
    const placementRegion = yield* Config.NonEmptyString("CLOUD_PLACEMENT_REGION").pipe(
      Config.option,
    );
    if (base === undefined)
      return yield* Effect.die(new Error("App UI requires EXECUTOR_APP_UI_BASE_URL"));
    return {
      ...(yield* workerCode(
        id,
        import.meta.url,
        workerBuild(worker, {
          appsPlatform:
            worker === "app-pages" && (yield* frontsBuildAppsPlatform.pipe(Effect.orDie)),
        }),
      )),
      ...(yield* worker === "app-pages" ? sampledCloudObservability : cloudObservability),
      env: {
        ...(yield* postHogBindings(id)).env,
        AppWorkflows: Cloudflare.Workflow("AppWorkflows", {
          className: "AppWorkflows",
          scriptName: (yield* Api).workerName,
        }),
        ...(yield* telemetryBindings(id)),
        ...(yield* sentryBindings(id)).env,
      },
      compatibility: {
        date: "2026-09-08",
        flags: ["nodejs_compat", "global_fetch_strictly_public", "no_brotli_content_encoding"],
      },
      ...(dev
        ? {}
        : Option.match(placementRegion, {
            onNone: () => ({}),
            onSome: (region) => ({ placement: { region } }),
          })),
      ...(worker === "app-pages-apps"
        ? { workersDev: false }
        : dev
          ? {}
          : { routes: [{ pattern: yield* cloudAppUiRoute.pipe(Effect.orDie) }] }),
      dev: {
        host: "127.0.0.1",
        port: (yield* cloudAppUiPort.pipe(Effect.orDie)) + (worker === "app-pages-apps" ? 1000 : 0),
        strictPort: true,
      },
    };
  });

export default class AppPages extends Cloudflare.Worker<AppPages>()(
  "AppPages",
  appPagesProps("app-pages"),
  appPagesRuntime,
) {}
