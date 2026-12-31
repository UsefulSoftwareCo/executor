import { NamedOrganizationsList, namedOwners } from "@executor-js/sdk/core";
import { namedOrganizationsLive } from "./infrastructure/named-organizations.ts";
import {
  appsHostDashboard,
  appsHostForwarder,
  viewAsExecutor,
} from "@executor-js/apps-host/portable";
import { HostedExecutor, requestServices } from "@executor-js/hosted-server";
import { appAddresses, hostedAppUi, type AppAddressRead } from "@executor-js/hosted-server/app-ui";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import * as Cloudflare from "alchemy/Cloudflare";
import { HostPaths } from "@executor-js/apps-host/contracts/host-api";
import { Effect, Layer, Ref, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import {
  HttpRouter,
  HttpServer,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { toRequestHttpEffect } from "@executor-js/telemetry/http";
import { cloudAppUiBase, cloudFlatAddresses } from "./contracts/app-ui.ts";
import { appDataSupervisors } from "./infrastructure/app-data.ts";
import { cloudAppSessions } from "./infrastructure/app-sessions.ts";
import { appsControlBindings, appsFormatPath } from "./infrastructure/apps-platform.ts";
import { AppsControl } from "./infrastructure/apps-control-worker.ts";
import { cloudAuthDatabase } from "./infrastructure/auth-database.ts";
import { cloudAddressStatus } from "./infrastructure/app-domain-status-apps.ts";
import {
  cloudAccountsPerExecution,
  cloudSettingsKey,
} from "./infrastructure/cloud-apps-accounts.ts";
import { CloudExecutorAccounts } from "./infrastructure/cloud-executor-accounts.ts";
import { withCloudAppsHost, type CloudAppsHostBindings } from "./infrastructure/cloud-apps-host.ts";
import {
  PublicRateLimitBindings,
  cloudPublicRateLimit,
  withCallerAddress,
} from "./infrastructure/cloud-public-rate-limit.ts";
import { servedRequest } from "./infrastructure/served-request.ts";
import { cloudServingProduct } from "./infrastructure/serving-product.ts";
import { cloudHosts } from "./infrastructure/stage.ts";
import {
  sampledCloudObservability,
  cloudTelemetry,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import { appsPlatformEnabled } from "./infrastructure/apps-platform-setting.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";

const Bindings = Schema.declare(
  (value): value is CloudAppsHostBindings =>
    typeof value === "object" &&
    value !== null &&
    "APPS_HOST" in value &&
    "APPS_BUILDER" in value &&
    "STORE" in value &&
    "AUTH" in value,
);

const withAccount = <
  Caller extends {
    readonly user: {
      readonly id: string;
      readonly name?: string | undefined;
      readonly email?: string | undefined;
    };
  },
>(
  sql: Effect.Success<Effect.Success<typeof GroupDatabase>>,
  caller: Caller,
) =>
  caller.user.name !== undefined && caller.user.email !== undefined
    ? Effect.succeed({
        ...caller,
        user: { id: caller.user.id, name: caller.user.name, email: caller.user.email },
      })
    : Effect.gen(function* () {
        const rows = yield* sql<{
          readonly name: string | null;
          readonly email: string | null;
        }>`select name, email from "user" where id = ${caller.user.id}`;
        const account = rows[0];
        return {
          ...caller,
          user: {
            id: caller.user.id,
            ...(account?.name == null ? {} : { name: account.name }),
            ...(account?.email == null ? {} : { email: account.email }),
          },
        };
      });

const Admitted = Schema.Union([
  Schema.Struct({ admitted: Schema.Literal(true) }),
  Schema.Struct({ admitted: Schema.Literal(false), retryAfterSeconds: Schema.Number }),
]);

const admitPublicWrite =
  (bindings: CloudAppsHostBindings) => async (app: string, address: string) => {
    const ask = () =>
      bindings.APPS_HOST.fetch(
        new Request(`https://apps-host.internal${HostPaths.admit(app)}`, {
          method: "POST",
          headers: { authorization: `Bearer ${bindings.AUTH}`, "content-type": "application/json" },
          body: JSON.stringify({ address }),
        }),
      );
    const first = await ask();
    const answer = first.status >= 500 ? await ask() : first;
    if (!answer.ok) throw new Error(`The app host did not admit a public write (${answer.status})`);
    return Schema.decodeUnknownSync(Admitted)(await answer.json());
  };

const noCaller = Effect.die(
  new Error("AppsControl reads apps through the dashboard view; it never calls an app's tools."),
);

export default AppsControl.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      main: import.meta.url,
      build: workerBuild("apps-control", {
        appsPlatform: yield* appsPlatformEnabled.pipe(Effect.orDie),
      }),
      ...(yield* sampledCloudObservability),
      workersDev: false,
      env: {
        ...(yield* appsControlBindings),
        ...(yield* telemetryBindings("AppsControl")),
      },
      compatibility: {
        date: "2026-09-08",
        flags: ["nodejs_compat", "global_fetch_strictly_public", "no_brotli_content_encoding"],
      },
    };
  }),
  Effect.gen(function* () {
    const appSessions = yield* cloudAppSessions;
    const base = yield* cloudAppUiBase.pipe(Effect.orDie);
    // external: a Worker gets a setting only if its setup reads it, so a request must not be the first to.
    const flat = yield* cloudFlatAddresses.pipe(Effect.orDie);
    const addresses = appAddresses((yield* cloudHosts.pipe(Effect.orDie)).browser, base, {
      flat: true,
    });
    const environment = yield* Cloudflare.WorkerEnvironment;
    const accounts = globalThis.__ALCHEMY_RUNTIME__
      ? cloudAccountsPerExecution({
          dashboardOrigin: addresses.dashboardOrigin,
          settingsKey: yield* cloudSettingsKey(environment.APPS_SETTINGS_KEY),
          owners: namedOwners(yield* NamedOrganizationsList),
        })
      : undefined;
    const product = yield* cloudServingProduct(yield* appDataSupervisors).pipe(
      Effect.provideService(CloudExecutorAccounts, accounts?.accountsFor),
    );
    const appUi = hostedAppUi(addresses);
    const bindings = Schema.decodeUnknownEffect(Bindings)(environment).pipe(Effect.orDie);
    const rateLimits = Schema.decodeUnknownEffect(PublicRateLimitBindings)(environment).pipe(
      Effect.orDie,
    );
    const services = requestServices(Layer.mergeAll(appSessions, product));
    const notFound = HttpServerResponse.empty({ status: 404 });
    const forward = Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const executor = yield* Effect.flatten(HostedExecutor);
      const sql = yield* Effect.flatten(GroupDatabase);
      const addressStatusOf = yield* cloudAddressStatus(
        environment.AppDomainCoordinator,
        base,
        flat,
      );
      if (accounts === undefined)
        return yield* Effect.die(
          new Error("AppsControl serves requests only under the Worker runtime, with accounts"),
        );
      const made = yield* accounts.accountsIn(sql);
      const wrapped = yield* withCloudAppsHost(
        yield* bindings,
        sql,
        addresses,
        addressStatusOf(sql),
        () =>
          Effect.die(
            new Error(
              "No app source in AppsControl, which serves apps and never builds their pages",
            ),
          ),
        made.options(executor),
        undefined,
        cloudPublicRateLimit(yield* rateLimits, admitPublicWrite(yield* bindings)),
      )(executor).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
      const viewed = viewAsExecutor(appsHostDashboard(wrapped, { caller: noCaller }).view(wrapped));
      const provided = <A, E>(effect: Effect.Effect<A, E, unknown>) =>
        effect.pipe(
          Effect.provideService(HostedExecutor, Effect.succeed(viewed)),
          Effect.provideContext(context),
        ) as Effect.Effect<A, E, HttpServerRequest.HttpServerRequest>;
      const readToday = <A, E>(effect: Effect.Effect<A, E, unknown>) =>
        effect.pipe(
          Effect.provideService(HostedExecutor, Effect.succeed(wrapped)),
          Effect.provideContext(context),
        ) as Effect.Effect<A, E, HttpServerRequest.HttpServerRequest>;
      const read = yield* Ref.make<AppAddressRead | undefined>(undefined);
      return yield* appsHostForwarder(wrapped, {
        app: readToday(appUi.address.read).pipe(
          Effect.tap((seen) => Ref.set(read, seen)),
          Effect.map((seen) => seen?.app?.id),
        ),
        versioned: () =>
          Effect.map(
            Ref.get(read),
            (seen) => seen?.app !== undefined && seen.app.activeVersion !== null,
          ),
        reserved: (pathname) => pathname.startsWith("/_executor/"),
        check: provided(appUi.address.check),
        caller: provided(
          Effect.gen(function* () {
            const caller = yield* appUi.address.caller;
            if (caller === undefined) return undefined;
            return yield* withAccount(sql, caller).pipe(
              Effect.mapError(() => HttpServerResponse.empty({ status: 503 })),
            );
          }),
        ),
        signIn: provided(appUi.address.signIn),
        respond: (response) =>
          response.pipe(
            HttpServerResponse.setHeader("cache-control", "no-store"),
            HttpServerResponse.setHeader("referrer-policy", "same-origin"),
          ),
      })(Effect.succeed(notFound));
    });
    const format = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host =
        new URL(request.url, "http://control.internal").searchParams.get("host") ?? undefined;
      const target = addresses.fromHost(host);
      if (target._tag === "None") return HttpServerResponse.jsonUnsafe({ format: null });
      const sql = yield* Effect.flatten(GroupDatabase);
      const find = target.value.find;
      const rows = yield* sql<{
        readonly today: boolean;
        readonly hosted: boolean;
      }>`select a.active_deployment is not null as today,
          exists (select 1 from apps_host_active h where h.app = a.id) as hosted
        from executor_apps a
        join organization o on a.owner = o.id or a.owner = 'organization:' || o.id
        where ${"slug" in find ? sql`a.slug = ${find.slug}` : sql`a.id = ${find.ids[0]}`}
        ${"slug" in target.value ? sql`and o.slug = ${target.value.slug}` : sql``}`;
      const row = rows[0];
      return HttpServerResponse.jsonUnsafe({
        format: row?.hosted === true ? "apps-host" : row?.today === true ? "today" : null,
      });
    });
    const routes = Layer.mergeAll(
      HttpRouter.add("GET", appsFormatPath, format).pipe(Layer.provide(services.layer)),
      HttpRouter.add("*", "*", withCallerAddress(forward)).pipe(Layer.provide(services.layer)),
    );
    const handle = yield* routes.pipe(
      Layer.provide(HttpServer.layerServices),
      toRequestHttpEffect,
      Effect.provideService(Layer.CurrentMemoMap, yield* Layer.makeMemoMap),
    );
    return {
      fetch: handle.pipe(
        Effect.catchIf(
          (error): error is HttpServerError.HttpServerError =>
            HttpServerError.isHttpServerError(error) && error.reason._tag === "RouteNotFound",
          () => Effect.succeed(notFound),
        ),
        Effect.catch((error) =>
          HttpServerError.isHttpServerError(error)
            ? Effect.fail(error)
            : Effect.succeed(HttpServerResponse.empty({ status: 500 })),
        ),
        servedRequest,
      ),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(cloudAuthDatabase, cloudTelemetry, namedOrganizationsLive)),
  ),
);
