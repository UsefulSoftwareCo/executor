import { CurrentPolicy } from "../contracts/authorization.ts";
import { APP_NOT_AVAILABLE, APP_NOT_OPENED } from "@executor-js/apps-host/contracts/page-notice";
import { orNoticeForPeople } from "@executor-js/apps-host/notice-response";
import { NewFormatReturnPath } from "@executor-js/apps-host/contracts/return-path";
import { CurrentUsage, recordUsage } from "../contracts/product-analytics.ts";
import { fullAuthority } from "@executor-js/authorization";
import { GroupDatabase } from "../contracts/groups.ts";
import { policyDatabase, requireAppAccess, requireAppUse } from "./resource-policy.ts";
import { recordAuthFailure, recordCaller, recordCredential, refuse } from "./auth-telemetry.ts";
import {
  viewerRequest,
  viewerProfile,
  type ManagedBrowser,
  AccountRequired,
  AccountNotFound,
  AccountSelectionInvalid,
  OAuthReconnectRequired,
  AppId,
  AppNotDeployed,
  AppAccounts,
  AppNotFound,
  accountProblems,
  providerDisplayName,
  VersionId,
  VersionNotFound,
  invocationEntries,
  type App,
  type VersionMetadata,
  requestRejections,
  activeId,
  isDeployed,
  isNewFormat,
} from "@executor-js/sdk/core";
import {
  AppSignInCallback,
  AppSignInCode,
  AppSignInId,
  AppReturnPath,
  appPrivateHeaders,
  appRedirect,
  appSignInCallback,
  appSignInFailed,
  type AppSignInFailure,
} from "apps/ui/auth";
import {
  AppUiApi,
  appIconRoute,
  appMenuBarRoute,
  appUiDocuments,
  appUiIcon,
  type AppUiDocument,
  UiVersionChanged,
  type UiOperation,
  UiFailed,
  UiForbidden,
  UiUnauthorized,
} from "apps/ui/contracts";
import {
  appAsset,
  appDocument,
  appFile,
  appIcon,
  assetPath,
  storedAppFile,
  appUiPages,
} from "apps/ui/serving";
import { receiveBrowserTelemetry } from "@executor-js/telemetry/http";
import { currentTraceContext, recordRoute } from "@executor-js/telemetry";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Random,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  AppSignInRefused,
  AppUiUnavailable,
  appPageStreamLife,
  HostedAppRuntime,
  HostedAppSessions,
  HostedAppUiApi,
  type AppUiAddressInvalid,
  type AppUiParent,
  type AppUiTarget,
} from "../contracts/app-ui.ts";
import {
  CurrentPrincipal,
  BearerAuthentication,
  SessionAuthentication,
  CurrentUserId,
  Principal,
} from "../contracts/auth.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import {
  CurrentOrganization,
  OrganizationForbidden,
  OrganizationId,
  OrganizationSlug,
  organizationOwner,
  type OrganizationAccess,
} from "../contracts/organization.ts";
import { organizationPresent } from "./organization-removals.ts";
import { appAccountReads, callerAccounts, stillLinked } from "./app-accounts.ts";
import { hasSwitchedAccounts } from "./device-account-cookie.ts";
import { isIsolated, type HostAddress, type appAddresses } from "./app-addresses.ts";
import { exactCookie } from "./exact-cookie.ts";

class CurrentAppUi extends Context.Service<
  CurrentAppUi,
  {
    readonly target: AppUiTarget;
    readonly app: App;
    readonly access: OrganizationAccess & { readonly userId: string };
  }
>()("hosted/CurrentAppUi") {}

const AppOrganizations = Schema.Array(
  Schema.Struct({ id: OrganizationId, slug: OrganizationSlug }),
);

const streamLifeEnds = Random.nextIntBetween(
  Duration.toMillis(appPageStreamLife.shortest),
  Duration.toMillis(appPageStreamLife.longest),
).pipe(Effect.flatMap(Effect.sleep));
const unavailable = () => new UiFailed({ reason: "unavailable" });
const anonymousNonNavigation = (request: HttpServerRequest.HttpServerRequest, cookieName: string) =>
  (request.method === "GET" || request.method === "HEAD") &&
  request.headers["sec-fetch-mode"] !== "navigate" &&
  !request.headers.accept?.includes("text/html") &&
  exactCookie(request.headers.cookie, cookieName) === undefined;
const accountIds = (accounts: AppAccounts) => [
  ...new Set(invocationEntries(accounts).flatMap(([, ids]) => ids)),
];
const privateJson = (value: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(value, { status, headers: appPrivateHeaders });
const failure = (error: UiUnauthorized | UiForbidden | UiFailed) =>
  privateJson(
    error,
    Schema.is(UiUnauthorized)(error) ? 401 : Schema.is(UiForbidden)(error) ? 403 : 422,
  );

export const appSessionCookie = (origin: string) =>
  `${new URL(origin).protocol === "https:" ? "__Host-" : ""}executor_app`;

export interface HostedUiPages {
  readonly main: boolean;
  readonly menuBar: boolean;
  readonly icon: boolean;
}

export interface AppAddressRead {
  readonly organization: { readonly id: OrganizationId; readonly slug: OrganizationSlug };
  readonly app: App | undefined;
}

export const CurrentAppAddressReadForOneRequest = Context.Reference<AppAddressRead | undefined>(
  "executor/hosted/CurrentAppAddressReadForOneRequest",
  { defaultValue: () => undefined },
);

export interface HostedAppsHostUi {
  readonly pages: <E, R>(
    todays: (app: App) => Effect.Effect<HostedUiPages, E, R>,
  ) => (app: App) => Effect.Effect<HostedUiPages, E, R>;
  readonly icon: <E, R>(
    todays: (app: App) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) => (app: App) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>;
}

export const hostedAppUi = <R = never>(
  addresses: ReturnType<typeof appAddresses>,
  domainStatus: (
    team: Pick<AppUiTarget, "slug"> & { readonly id: AppUiTarget["organization"] },
  ) => Effect.Effect<
    "flat" | "ready" | "pending" | "failed",
    UiFailed | AppUiAddressInvalid,
    R
  > = () => Effect.succeed("ready"),
  appsHost?: HostedAppsHostUi,
  viewerSettings?: () => ManagedBrowser | undefined,
) => {
  const requestOrigin = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const host = addresses.fromHost(request.headers.host);
    if (Option.isNone(host)) return yield* refuse("app_not_found", new UiForbidden());
    const safe = request.method === "GET" || request.method === "HEAD";
    if (
      (!safe && request.headers.origin !== host.value.origin) ||
      (request.headers.origin !== undefined && request.headers.origin !== host.value.origin) ||
      (request.headers["sec-fetch-site"] === "cross-site" &&
        !(request.method === "GET" && request.headers["sec-fetch-mode"] === "navigate"))
    )
      return yield* refuse("origin_mismatch", new UiForbidden());
    return { request, host: host.value };
  });
  const lookup = (host: HostAddress) =>
    Effect.gen(function* () {
      const shared = yield* CurrentAppAddressReadForOneRequest;
      if (shared !== undefined) return shared;
      return yield* readAddress(host);
    });
  const appOrganization = (app: AppId) =>
    Effect.gen(function* () {
      const sql = yield* Effect.flatten(GroupDatabase);
      const rows = yield* sql`select o.id, o.slug from executor_apps a
        join organization o on o.id = substr(a.owner, 14)
        where a.id = ${app} and starts_with(a.owner, 'organization:')
        and ${organizationPresent(sql, sql`o.id`)}`;
      return yield* Schema.decodeUnknownEffect(AppOrganizations)(rows);
    }).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap(([organization]) =>
        organization === undefined
          ? refuse("organization_not_found", new UiForbidden())
          : Effect.succeed(organization),
      ),
    );
  const readAddress = (host: HostAddress) =>
    Effect.gen(function* () {
      const sessions = yield* HostedAppSessions;
      const organization =
        "flat" in host
          ? yield* appOrganization(host.find.ids[0])
          : yield* sessions.organization({ slug: host.slug });
      const executor = yield* Effect.flatten(HostedExecutor).pipe(Effect.mapError(unavailable));
      const matches = yield* executor.apps
        .list({ owner: organizationOwner(organization.id), ...host.find })
        .pipe(Effect.mapError(unavailable));
      return { organization, app: matches[0] };
    });
  const target = Effect.gen(function* () {
    const { request, host } = yield* requestOrigin;
    const { organization, app } = yield* lookup(host);
    if (app === undefined) return yield* refuse("app_not_found", new UiForbidden());
    return {
      request,
      app,
      target: {
        app: app.id,
        slug: organization.slug,
        origin: host.origin,
        organization: organization.id,
      },
    };
  });
  const readVersion = (app: App, requested?: VersionId) =>
    Effect.gen(function* () {
      const id = requested ?? activeId(app);
      if (id === null) return yield* unavailable();
      const executor = yield* Effect.flatten(HostedExecutor);
      return yield* executor.apps.version({
        owner: app.owner,
        app: app.id,
        version: id,
        versionOwner: app.owner,
      });
    }).pipe(
      Effect.mapError((error) =>
        Schema.is(AppNotFound)(error) || Schema.is(VersionNotFound)(error)
          ? new UiForbidden()
          : unavailable(),
      ),
    );
  const loadApp = (target: AppUiTarget) =>
    Effect.flatten(HostedExecutor).pipe(
      Effect.flatMap((executor) =>
        executor.apps.get({
          owner: organizationOwner(target.organization),
          app: target.app,
        }),
      ),
      Effect.mapError((error) =>
        Schema.is(AppNotFound)(error) ? new UiForbidden() : unavailable(),
      ),
    );
  const secure = (origin: string) => new URL(origin).protocol === "https:";
  const sessionCookie = appSessionCookie;
  const attemptCookie = (origin: string, request: string) =>
    `${secure(origin) ? "__Host-" : ""}executor_app_attempt_${request}`;
  const cookieOptions = (origin: string) => ({
    path: "/",
    httpOnly: true,
    secure: secure(origin),
    sameSite: "lax" as const,
  });
  const authorizeTarget = (resolved: Effect.Success<typeof target>) =>
    Effect.gen(function* () {
      const token = Schema.decodeUnknownOption(AppSignInCode)(
        exactCookie(resolved.request.headers.cookie, sessionCookie(resolved.target.origin)),
      );
      if (Option.isNone(token))
        return yield* Effect.andThen(
          recordCredential({ kind: "none" }),
          refuse("missing", new UiUnauthorized()),
        );
      yield* recordCredential({ kind: "app_session" });
      const sessions = yield* HostedAppSessions;
      const identity = yield* sessions.current(resolved.target, token.value);
      yield* recordCredential({
        kind: "app_session",
        user: identity.userId,
        impersonatedBy: identity.impersonatedBy,
      });
      const app = resolved.app;
      const access = yield* requireAppUse(app, resolved.target.organization, identity.userId).pipe(
        Effect.mapError((error) =>
          Schema.is(OrganizationForbidden)(error) ? new UiForbidden() : unavailable(),
        ),
        Effect.tapErrorTag("UiForbidden", () => recordAuthFailure("resource_denied")),
      );
      yield* recordCaller(resolved.target.organization, identity.userId);
      return { ...resolved, access, app };
    });
  const authorize = Effect.flatMap(target, authorizeTarget);
  const assets = (version: VersionMetadata, path: string) =>
    Effect.gen(function* () {
      const runtime = yield* HostedAppRuntime;
      if (runtime.asset === undefined) return yield* unavailable();
      const asset = yield* runtime
        .asset({ build: version.build, path })
        .pipe(Effect.mapError(unavailable));
      return asset === undefined || "body" in asset
        ? asset
        : storedAppFile(
            { contentType: asset.contentType, size: asset.size, etag: asset.object },
            (range) => asset.read(range).pipe(Effect.map((body) => Option.some({ body }))),
          );
    });
  const beginSignIn = (resolved: Effect.Success<typeof target>) =>
    Effect.gen(function* () {
      if (!isDeployed(resolved.app)) return yield* unavailable();
      const url = new URL(resolved.request.url, resolved.target.origin);
      const returnTo = yield* Schema.decodeUnknownEffect(
        isNewFormat(resolved.app) ? NewFormatReturnPath : AppReturnPath,
      )(url.pathname + url.search).pipe(Effect.mapError(() => new UiForbidden()));
      const sessions = yield* HostedAppSessions;
      const attempt = yield* sessions.begin(resolved.target, returnTo);
      const login = new URL("/app-auth", addresses.dashboardOrigin);
      login.searchParams.set("request", attempt.request);
      return yield* appRedirect(login.href).pipe(
        HttpServerResponse.setCookie(
          attemptCookie(resolved.target.origin, attempt.request),
          Redacted.value(attempt.proof),
          { ...cookieOptions(resolved.target.origin), maxAge: "10 minutes" },
        ),
        Effect.orDie,
      );
    });
  const authorizeAttempt = (
    request: AppSignInId,
    parent: AppUiParent,
    user: Principal["userId"],
    isolated = false,
  ) =>
    Effect.gen(function* () {
      const sessions = yield* HostedAppSessions;
      const pending = yield* sessions.pending(request);
      const attempt = pending.target;
      const [organization, app, access] = yield* Effect.all(
        [
          sessions.organization({ id: attempt.organization }),
          loadApp(attempt),
          sessions.access(parent, user, attempt),
        ],
        { concurrency: "unbounded" },
      );
      if (!addresses.enabled || organization.slug !== attempt.slug) return yield* new UiForbidden();
      yield* requireAppAccess(attempt.app, "use").pipe(
        Effect.provideService(CurrentOrganization, access),
        Effect.provideService(CurrentUserId, user),
        Effect.mapError(() => new UiForbidden()),
      );
      if (!isDeployed(app)) return yield* unavailable();
      const redirect = yield* addresses.signInRedirect(
        app,
        pending,
        typeof parent === "string" ? { isolatedUser: isolated ? user : undefined } : undefined,
      );
      if (redirect !== undefined) return redirect;
      const code = yield* sessions.grant(request, attempt, parent, user);
      return appSignInCallback(attempt.origin, request, Redacted.value(code));
    });
  const signInFailure = (error: { readonly _tag: string }): AppSignInFailure =>
    error._tag === "UiUnauthorized"
      ? "ended"
      : error._tag === "UiForbidden" || error._tag === "OrganizationForbidden"
        ? "forbidden"
        : "unavailable";
  const launch = (open: string, id: string | null, user: Principal["userId"] | undefined) =>
    Effect.gen(function* () {
      const host = addresses.fromHost(URL.parse(open)?.host);
      if (Option.isNone(host) || host.value.origin !== open) return yield* new UiForbidden();
      const app = yield* Schema.decodeUnknownEffect(AppId)(id).pipe(
        Effect.mapError(() => new UiForbidden()),
      );
      if ("flat" in host.value) {
        if (host.value.find.ids[0] !== app || isIsolated(host.value.flat))
          return yield* new UiForbidden();
        return user === undefined
          ? open
          : yield* addresses.isolatedOrigin({ id: app }, undefined, user);
      }
      if (!("slug" in host.value.find)) return yield* new UiForbidden();
      return yield* addresses.browserOrigin(
        { id: app, slug: host.value.find.slug },
        host.value.slug,
        user,
      );
    });
  const signIn = <E, R>(page: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, addresses.dashboardOrigin);
      const attempt = Schema.decodeUnknownOption(AppSignInId)(url.searchParams.get("request"));
      const open = url.searchParams.get("open");
      if (Option.isNone(attempt) && open === null) return yield* page;
      const principal = yield* Effect.flatMap(SessionAuthentication, (authentication) =>
        authentication.current(new Headers(request.headers)),
      );
      if (principal === null) {
        const login = new URLSearchParams({ redirect: `/app-auth${url.search}` });
        return appRedirect(`/login?${login}`);
      }
      const isolated = hasSwitchedAccounts(request.cookies);
      const location = Option.isSome(attempt)
        ? authorizeAttempt(attempt.value, principal.sessionId, principal.userId, isolated)
        : launch(open ?? "", url.searchParams.get("app"), isolated ? principal.userId : undefined);
      return yield* location.pipe(
        Effect.map(appRedirect),
        Effect.catch((error) =>
          Effect.succeed(
            appRedirect(`/app-auth?${new URLSearchParams({ failure: signInFailure(error) })}`),
          ),
        ),
      );
    });
  const dashboard = HttpApiBuilder.group(HostedAppUiApi, "appUi", (handlers) =>
    handlers
      .handle("location", ({ params }) =>
        Effect.gen(function* () {
          const access = yield* CurrentOrganization;
          yield* requireAppAccess(params.app, "use");
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner: access.owner, app: params.app });
          const active = activeId(app);
          if (active === null) return yield* new AppNotDeployed({ app: app.id });
          const todays = (found: App) =>
            Effect.gen(function* () {
              const version = yield* executor.apps.version({
                owner: found.owner,
                app: found.id,
                version: active,
                versionOwner: found.owner,
              });
              return yield* appUiPages((path) => assets(version, path)).pipe(
                Effect.mapError(() => new AppUiUnavailable()),
              );
            });
          const pages = yield* (appsHost === undefined ? todays : appsHost.pages(todays))(app);
          if (!pages.main)
            return { status: "unavailable" as const, url: null, reason: "no_ui" as const };
          if (!addresses.enabled)
            return { status: "unavailable" as const, url: null, reason: "no_app_domain" as const };
          const sessions = yield* HostedAppSessions;
          const organization = yield* sessions
            .organization({ id: access.organization })
            .pipe(Effect.mapError(() => new AppUiUnavailable()));
          const domain = yield* domainStatus(organization).pipe(
            Effect.catchTag("UiFailed", () => Effect.fail(new AppUiUnavailable())),
          );
          const url = yield* (
            domain === "flat" ? addresses.flatOrigin(app) : addresses.origin(app, organization.slug)
          ).pipe(Effect.catchTag("UiFailed", () => Effect.fail(new AppUiUnavailable())));
          const status = domain === "flat" ? "ready" : domain;
          return status === "ready"
            ? {
                status,
                url,
                name: app.name,
                icon: pages.icon,
                menuBar: pages.menuBar,
              }
            : { status, url: null };
        }),
      )
      .handle("icon", ({ params }) =>
        Effect.gen(function* () {
          const access = yield* CurrentOrganization;
          yield* requireAppAccess(params.app, "use");
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner: access.owner, app: params.app });
          const active = activeId(app);
          if (active === null)
            return HttpServerResponse.empty({ status: 404, headers: appPrivateHeaders });
          const todays = (found: App) =>
            Effect.gen(function* () {
              const version = yield* executor.apps.version({
                owner: found.owner,
                app: found.id,
                version: active,
                versionOwner: found.owner,
              });
              const drawing = yield* assets(version, appUiIcon.asset).pipe(
                Effect.mapError(() => new AppUiUnavailable()),
              );
              return yield* appIcon(drawing, version.build).pipe(
                Effect.mapError(() => new AppUiUnavailable()),
              );
            });
          return yield* (appsHost === undefined ? todays : appsHost.icon(todays))(app);
        }),
      )
      .handleRaw("browser", ({ params }) =>
        Effect.gen(function* () {
          const principal = yield* CurrentPrincipal;
          const access = yield* CurrentOrganization;
          const request = yield* HttpServerRequest.HttpServerRequest;
          const browser = viewerSettings?.();
          if (
            principal.impersonatedBy ||
            request.headers.authorization ||
            request.headers.origin !== addresses.dashboardOrigin ||
            request.headers["x-executor-viewer"] !== "1" ||
            principal.userId !== (yield* CurrentUserId)
          )
            return yield* new OrganizationForbidden();
          yield* requireAppAccess(params.app, "use");
          if (!browser)
            return HttpServerResponse.empty({ status: 404, headers: appPrivateHeaders });
          const executor = yield* Effect.flatten(HostedExecutor);
          const app = yield* executor.apps.get({ owner: access.owner, app: params.app });
          if (!isDeployed(app) || isNewFormat(app))
            return yield* new AppNotDeployed({ app: app.id });
          const profile = request.headers["x-executor-profile"];
          const links = profile
            ? (yield* appAccountReads(yield* policyDatabase, {
                subject: principal.userId,
                app: app.id,
              })).app
            : [];
          const selected = viewerProfile(app.requirements.accounts, profile, links);
          if (!selected) return yield* new OrganizationForbidden();
          return yield* viewerRequest(
            browser,
            {
              app: app.id,
              organization: access.organization,
              user: principal.userId,
              ...selected,
            },
            params.action,
            principal.sessionId,
            request,
          );
        }),
      )
      .handle("signIn", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const refused = (reason: AppSignInFailure) => new AppSignInRefused({ reason });
          if (request.headers.authorization === undefined)
            return yield* refuse("missing", refused("forbidden"));
          const { organization } = yield* CurrentOrganization;
          const bearer = yield* BearerAuthentication;
          const caller = yield* bearer
            .authenticate(new Headers(request.headers), organization)
            .pipe(Effect.mapError(() => refused("forbidden")));
          if (caller.grant === undefined || caller.access.organization !== organization)
            return yield* refuse("bearer_not_allowed", refused("forbidden"));
          const user = yield* Schema.decodeUnknownEffect(Principal.fields.userId)(
            caller.userId,
          ).pipe(Effect.mapError(() => refused("unavailable")));
          const location = yield* authorizeAttempt(
            payload.request,
            { grant: caller.grant.id },
            user,
          ).pipe(Effect.mapError((error) => refused(signInFailure(error))));
          return { location };
        }),
      ),
  ).pipe(Layer.provide(requestRejections));
  const dataFailure = (error: unknown) =>
    Schema.is(OrganizationForbidden)(error)
      ? new UiForbidden()
      : new UiFailed({
          reason:
            Schema.is(AccountRequired)(error) ||
            Schema.is(AccountNotFound)(error) ||
            Schema.is(AccountSelectionInvalid)(error) ||
            Schema.is(OAuthReconnectRequired)(error)
              ? "account_required"
              : "operation_failed",
        });
  const dataInput = (payload: typeof UiOperation.Type, current: typeof CurrentAppUi.Service) =>
    Effect.gen(function* () {
      const version = yield* Schema.decodeUnknownEffect(VersionId)(payload.version).pipe(
        Effect.mapError(unavailable),
      );
      if (version !== activeId(current.app)) return yield* new UiVersionChanged();
      const accounts = yield* callerAccounts(current.app).pipe(
        Effect.provideService(CurrentOrganization, current.access),
        Effect.provideService(CurrentPolicy, fullAuthority),
        Effect.provideService(CurrentUserId, current.access.userId),
        Effect.mapError(dataFailure),
      );
      return {
        current,
        input: {
          app: current.app.id,
          version,
          accounts,
          name: payload.name,
          input: payload.input,
        },
      };
    });
  const data = (kind: "query" | "mutate", payload: typeof UiOperation.Type) =>
    Effect.gen(function* () {
      const current = yield* CurrentAppUi;
      const { input } = yield* dataInput(payload, current);
      const executor = yield* Effect.flatten(HostedExecutor).pipe(Effect.mapError(unavailable));
      return yield* executor.appData[kind](input).pipe(
        Effect.provideService(CurrentOrganization, current.access),
        Effect.provideService(CurrentPolicy, fullAuthority),
        Effect.provideService(CurrentUserId, current.access.userId),
        Effect.provideService(CurrentUsage, { source: "app_ui" }),
        Effect.mapError(dataFailure),
      );
    });
  const calls = HttpApiBuilder.group(AppUiApi, "ui", (handlers) =>
    handlers
      .handle("query", ({ payload }) => data("query", payload))
      .handle("mutate", ({ payload }) => data("mutate", payload))
      .handle("subscribe", ({ payload }) =>
        Effect.gen(function* () {
          const current = yield* CurrentAppUi;
          const { input } = yield* dataInput(payload, current);
          const executor = yield* Effect.flatten(HostedExecutor).pipe(Effect.mapError(unavailable));
          const check = authorize.pipe(
            Effect.flatMap((fresh) => dataInput(payload, fresh)),
            Effect.flatMap((fresh) =>
              stillLinked(input.accounts, fresh.input.accounts)
                ? Effect.void
                : Effect.fail(new UiFailed({ reason: "account_required" })),
            ),
          );
          const request = yield* HttpServerRequest.HttpServerRequest;
          const sessions = yield* HostedAppSessions;
          const executorService = yield* HostedExecutor;
          const groups = yield* GroupDatabase;
          const access = check.pipe(
            Effect.provideService(HttpServerRequest.HttpServerRequest, request),
            Effect.provideService(HostedAppSessions, sessions),
            Effect.provideService(HostedExecutor, executorService),
            Effect.provideService(GroupDatabase, groups),
          );
          const source = yield* executor.appData
            .subscribe(input)
            .pipe(
              Effect.provideService(CurrentUserId, current.access.userId),
              Effect.provideService(CurrentOrganization, current.access),
              Effect.provideService(CurrentUsage, { source: "app_ui" }),
              Effect.mapError(dataFailure),
            );
          return Stream.merge(
            source.pipe(
              Stream.provideService(CurrentUserId, current.access.userId),
              Stream.provideService(CurrentOrganization, current.access),
              Stream.provideService(GroupDatabase, groups),
              Stream.catch((error) =>
                Stream.fromEffect(
                  access.pipe(
                    Effect.provideService(CurrentAppAddressReadForOneRequest, undefined),
                    Effect.flatMap(() => Effect.fail(dataFailure(error))),
                  ),
                ),
              ),
              Stream.mapEffect((snapshot) =>
                Effect.gen(function* () {
                  if (snapshot.revision > 0)
                    yield* access.pipe(
                      Effect.provideService(CurrentAppAddressReadForOneRequest, undefined),
                      Effect.withSpan("app.ui.snapshot.authorize"),
                    );
                  return {
                    type: "snapshot" as const,
                    value: snapshot.value,
                    trace: yield* currentTraceContext,
                  };
                }).pipe(Effect.withSpan("app.ui.snapshot.send")),
              ),
            ),
            Stream.tick("5 seconds").pipe(
              Stream.drop(1),
              Stream.mapEffect(() =>
                access.pipe(
                  Effect.provideService(CurrentAppAddressReadForOneRequest, undefined),
                  Effect.withSpan("app.ui.heartbeat.authorize"),
                ),
              ),
              Stream.map(() => ({ type: "heartbeat" as const })),
            ),
          ).pipe(Stream.haltWhen(streamLifeEnds));
        }),
      ),
  );
  const htmlFailure = Effect.catchTags({
    UiUnauthorized: () =>
      Effect.succeed(
        HttpServerResponse.text("Sign in to this app to continue.", {
          status: 401,
          headers: appPrivateHeaders,
        }),
      ),
    UiForbidden: () =>
      orNoticeForPeople(
        APP_NOT_AVAILABLE,
        HttpServerResponse.text("App unavailable.", { status: 403, headers: appPrivateHeaders }),
      ),
    UiFailed: () =>
      orNoticeForPeople(
        APP_NOT_OPENED,
        HttpServerResponse.text("App unavailable.", { status: 422, headers: appPrivateHeaders }),
      ),
  });
  const revokedEvent = "event: revoked\ndata: {}\n\n";
  const eventStream = {
    contentType: "text/event-stream",
    headers: { ...appPrivateHeaders, "x-accel-buffering": "no" },
  };
  // external: An EventSource never connects again after an error status, so a page that comes back
  // hears a refusal as an event, and tries again when a 200 ends without one.
  const refusedAsEvents = <A, E, R>(opened: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.headers.accept?.includes("text/event-stream") !== true) return yield* opened;
      const events = (text: string) => Effect.succeed(HttpServerResponse.text(text, eventStream));
      return yield* opened.pipe(
        Effect.catchIf(Schema.is(UiUnauthorized), () => events(revokedEvent)),
        Effect.catchIf(Schema.is(UiForbidden), () => events(revokedEvent)),
        Effect.catchIf(Schema.is(UiFailed), () => events(": unavailable\n\n")),
      );
    });
  const versions = Effect.gen(function* () {
    const current = yield* authorize;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const sessions = yield* HostedAppSessions;
    const executor = yield* HostedExecutor;
    const groups = yield* GroupDatabase;
    const version = authorize.pipe(
      Effect.map(({ app }) => activeId(app)),
      Effect.provideService(CurrentAppAddressReadForOneRequest, undefined),
      Effect.withSpan("app.ui.version.authorize"),
      Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      Effect.provideService(HostedAppSessions, sessions),
      Effect.provideService(HostedExecutor, executor),
      Effect.provideService(GroupDatabase, groups),
    );
    const stream = Stream.make(activeId(current.app)).pipe(
      Stream.concat(
        Stream.tick("5 seconds").pipe(
          Stream.drop(1),
          Stream.mapEffect(() => version),
        ),
      ),
      Stream.map(
        (version) =>
          `event: version\ndata: ${JSON.stringify({ version, deployment: version })}\n\n`,
      ),
      Stream.catchTags({
        UiUnauthorized: () => Stream.make(revokedEvent),
        UiForbidden: () => Stream.make(revokedEvent),
      }),
      Stream.haltWhen(streamLifeEnds),
      Stream.encodeText,
    );
    return HttpServerResponse.stream(stream, eventStream);
  }).pipe(refusedAsEvents, htmlFailure);
  const render = (document: AppUiDocument) =>
    Effect.gen(function* () {
      yield* recordRoute(document === "main" ? "/:page" : appMenuBarRoute);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host = addresses.fromHost(request.headers.host);
      if (Option.isSome(host) && anonymousNonNavigation(request, sessionCookie(host.value.origin)))
        return yield* Effect.andThen(
          recordCredential({ kind: "none" }),
          refuse("missing", new UiForbidden()),
        );
      const resolved = yield* target;
      const navigation =
        request.method === "GET" &&
        (request.headers["sec-fetch-mode"] === "navigate" ||
          request.headers.accept?.includes("text/html"));
      const authorized = yield* authorizeTarget(resolved).pipe(
        Effect.map(Option.some),
        Effect.catchTag("UiUnauthorized", (error) =>
          navigation ? Effect.succeed(Option.none()) : Effect.fail(error),
        ),
      );
      if (Option.isNone(authorized)) return yield* beginSignIn(resolved);
      const current = authorized.value;
      const version = yield* readVersion(current.app);
      if (document === "main") {
        const file = yield* appFile({
          origin: current.target.origin,
          asset: (path) => assets(version, path),
        });
        if (Option.isSome(file)) return file.value;
      }
      const page = appUiDocuments[document].asset;
      const executor = yield* Effect.flatten(HostedExecutor).pipe(Effect.mapError(unavailable));
      const asCaller = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(CurrentOrganization, current.access),
          Effect.provideService(CurrentPolicy, fullAuthority),
          Effect.provideService(CurrentUserId, current.access.userId),
        );
      const fix = new URL(
        `/org/${encodeURIComponent(current.target.slug)}/apps/${current.app.id}`,
        addresses.dashboardOrigin,
      );
      fix.searchParams.set("view", "accounts");
      const accountReads = Effect.gen(function* () {
        const resolution = yield* callerAccounts(current.app).pipe(
          asCaller,
          Effect.map((accounts) => ({ kind: "resolved" as const, accounts })),
          Effect.catchTag("AccountRequired", (error) =>
            Effect.succeed({ kind: "missing" as const, slot: error.slot }),
          ),
          Effect.mapError((error) =>
            Schema.is(OrganizationForbidden)(error) ? new UiForbidden() : unavailable(),
          ),
        );
        if (resolution.kind === "missing") {
          const requirement = current.app.requirements.accounts[resolution.slot];
          if (requirement === undefined) return yield* unavailable();
          return {
            accounts: undefined,
            notice: {
              app: current.app.name,
              problems: [
                {
                  provider: providerDisplayName(requirement.definition),
                  reason: "missing" as const,
                },
              ],
              fix: fix.href,
            },
          };
        }
        const used = accountIds(resolution.accounts);
        if (used.length === 0) return { accounts: resolution.accounts, notice: undefined };
        const found = yield* Effect.forEach(used, (account) =>
          Effect.all({
            account: executor.accounts.get({ owner: current.access.owner, account }),
            health: executor.accounts.health({
              owner: current.access.owner,
              account,
              apps: [current.app.id],
            }),
          }).pipe(
            Effect.map((entry) => [[account, entry] as const]),
            Effect.catchTag("AccountNotFound", () => Effect.succeed([])),
            Effect.mapError(unavailable),
          ),
        );
        const problems = accountProblems(current.app, resolution.accounts, new Map(found.flat()));
        return {
          accounts: resolution.accounts,
          notice:
            problems.length === 0 ? undefined : { app: current.app.name, problems, fix: fix.href },
        };
      });
      const [{ accounts, notice }, index] = yield* Effect.all(
        [accountReads, Effect.exit(assets(version, page))],
        { concurrency: 2 },
      );
      const rendered = yield* appDocument({
        document,
        accountIds: accounts?.user,
        accounts: notice,
        version: version.id,
        asset: (path) => (path === page ? index : assets(version, path)),
      });
      if (Exit.isSuccess(index) && index.value !== undefined)
        yield* recordUsage("app_viewed", { app_id: current.app.id, version_id: version.id }).pipe(
          Effect.provideService(CurrentUserId, current.access.userId),
          Effect.provideService(CurrentOrganization, current.access),
          Effect.provideService(CurrentUsage, { source: "app_ui" }),
        );
      return rendered;
    }).pipe(htmlFailure);
  const page = render("main");
  const menuBar = render("menuBar");
  const icon = Effect.gen(function* () {
    yield* recordRoute(appIconRoute);
    const current = yield* authorize;
    const version = yield* readVersion(current.app);
    return yield* appIcon(yield* assets(version, appUiIcon.asset), version.build);
  }).pipe(htmlFailure);
  const callback = Effect.gen(function* () {
    const resolved = yield* target;
    const url = new URL(resolved.request.url, resolved.target.origin);
    const query = yield* Schema.decodeUnknownEffect(AppSignInCallback)({
      request: url.searchParams.get("request"),
      code: url.searchParams.get("code"),
    }).pipe(Effect.mapError(() => new UiUnauthorized()));
    const proof = Schema.decodeUnknownOption(AppSignInCode)(
      exactCookie(
        resolved.request.headers.cookie,
        attemptCookie(resolved.target.origin, query.request),
      ),
    );
    if (Option.isNone(proof)) return yield* new UiUnauthorized();
    const sessions = yield* HostedAppSessions;
    const completed = yield* sessions.complete(
      resolved.target,
      query.request,
      query.code,
      proof.value,
    );
    return yield* appRedirect(completed.returnTo).pipe(
      HttpServerResponse.setCookie(
        sessionCookie(resolved.target.origin),
        Redacted.value(completed.token),
        {
          ...cookieOptions(resolved.target.origin),
          maxAge: Math.max(0, completed.expiresAt.getTime() - (yield* Clock.currentTimeMillis)),
        },
      ),
      Effect.flatMap(
        HttpServerResponse.expireCookie(
          attemptCookie(resolved.target.origin, query.request),
          cookieOptions(resolved.target.origin),
        ),
      ),
      Effect.orDie,
    );
  }).pipe(
    Effect.catchTag("UiUnauthorized", () => Effect.succeed(appSignInFailed())),
    htmlFailure,
  );
  const asset = Effect.gen(function* () {
    yield* recordRoute("/_executor/assets/:version/:asset");
    const current = yield* authorize;
    const params = yield* HttpRouter.schemaPathParams(
      Schema.Struct({ version: VersionId, "*": Schema.NonEmptyString }),
    ).pipe(Effect.mapError(unavailable));
    const version = yield* readVersion(current.app, params.version);
    const path = Option.getOrUndefined(assetPath(params["*"]));
    if (path === undefined) return yield* appAsset(undefined, version.build, params["*"]);
    return yield* appAsset(yield* assets(version, path), version.build, path);
  }).pipe(htmlFailure);
  const originAccess = HttpRouter.middleware((response) =>
    requestOrigin.pipe(
      Effect.matchEffect({
        onFailure: (error) => Effect.succeed(failure(error)),
        onSuccess: () => response,
      }),
    ),
  );
  const sessionAccess = HttpRouter.middleware<{ provides: CurrentAppUi }>()((response) =>
    authorize.pipe(
      Effect.matchEffect({
        onFailure: (error) => Effect.succeed(failure(error)),
        onSuccess: (current) => response.pipe(Effect.provideService(CurrentAppUi, current)),
      }),
    ),
  );
  const telemetry = (signal: "traces" | "logs") =>
    authorize.pipe(
      Effect.flatMap(({ app }) => receiveBrowserTelemetry(signal, activeId(app) ?? undefined)),
      htmlFailure,
    );
  const address = {
    read: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host = addresses.fromHost(request.headers.host);
      if (Option.isNone(host)) return undefined;
      return yield* readAddress(host.value);
    }).pipe(Effect.orElseSucceed((): AppAddressRead | undefined => undefined)),
    app: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host = addresses.fromHost(request.headers.host);
      if (Option.isNone(host)) return undefined;
      const { app } = yield* lookup(host.value);
      return app?.id;
    }).pipe(Effect.orElseSucceed((): string | undefined => undefined)),
    check: requestOrigin.pipe(Effect.asVoid, Effect.mapError(failure)),
    caller: authorize.pipe(
      Effect.map(({ access }) => ({
        user: { id: access.userId },
        organization: { id: access.organization },
        role: access.role,
      })),
      Effect.catchTag("UiUnauthorized", () => Effect.succeed(undefined)),
      Effect.mapError(failure),
    ),
    signIn: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const navigation =
        request.method === "GET" &&
        (request.headers["sec-fetch-mode"] === "navigate" ||
          request.headers.accept?.includes("text/html") === true);
      if (!navigation) return failure(new UiUnauthorized());
      return yield* Effect.flatMap(target, beginSignIn).pipe(
        Effect.catch((error) => Effect.succeed(failure(error))),
      );
    }),
  };
  return {
    address,
    signIn,
    callback,
    dashboard,
    calls,
    page,
    menuBar,
    icon,
    asset,
    versions,
    originAccess,
    sessionAccess,
    telemetry,
  };
};
