import { Cause, Config, Effect, Exit, Option } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { Executor } from "@executor-js/sdk/core";
import type { CallerIdentity } from "../../../apps-next/src/contract.ts";
import { appsHostAccountLink, appsHostPlane } from "./executor.ts";
import { AppId } from "@executor-js/sdk/core";
import { hostOnlyCookies } from "./host-only-cookies.ts";
import { eventsMethodOf, refuseAppEvents } from "./events-answer.ts";
import { AUTHORIZATION_WITHHELD_HEADER, HOST_FAILURE_HEADER } from "../contracts/host-api.ts";
import {
  APP_NOT_ANSWERING,
  APP_NOT_AVAILABLE,
  APP_NOT_OPENED,
  withFailureNotice,
  type PageNotice,
} from "../contracts/page-notice.ts";
import { isNavigation } from "../contracts/navigation.ts";
import { servedByAppHost } from "../contracts/page-host-paths.ts";
import { noticeResponse } from "./notice-response.ts";
import {
  cacheHeader,
  cachePolicy,
  keptAssetPath,
  isDocument,
  pageFileResponse,
  routePageRequest,
  indexOnlyAfterTheAppHasNoRouteSoAppHtmlRoutesWin,
  type CachePolicy,
  type PageRoute,
} from "./page-serve.ts";

type Request = HttpServerRequest.HttpServerRequest;

export interface AppAddressAccess {
  readonly app: Effect.Effect<string | undefined, never, Request>;
  readonly versioned: (app: string) => Effect.Effect<boolean | undefined, never, Request>;
  readonly reserved: (pathname: string) => boolean;
  readonly check: Effect.Effect<void, HttpServerResponse.HttpServerResponse, Request>;
  readonly caller: Effect.Effect<
    CallerIdentity | undefined,
    HttpServerResponse.HttpServerResponse,
    Request
  >;
  readonly signIn: Effect.Effect<HttpServerResponse.HttpServerResponse, never, Request>;
  readonly respond: (
    response: HttpServerResponse.HttpServerResponse,
  ) => HttpServerResponse.HttpServerResponse;
  readonly platformCredential?: ((authorization: string) => boolean) | undefined;
}

const credentialPrefixes = ["exp_", "exsec_", "exsec2_"];

export const executorCredential = (authorization: string) => {
  const value = authorization.replace(/^(Bearer|Basic)\s+/iu, "");
  return credentialPrefixes.some((prefix) => value.startsWith(prefix));
};

const fromTheAppsOwnPage = (request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
}) => {
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
};

const exactly = (body: ReadableStream<Uint8Array>, declared: number) => {
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        seen += chunk.byteLength;
        if (seen > declared)
          controller.error(
            new Error(`The request's body is longer than its content-length, ${declared}`),
          );
        else controller.enqueue(chunk);
      },
      flush: (controller) => {
        if (seen < declared)
          controller.error(
            new Error(`The request's body ended at ${seen} of its content-length, ${declared}`),
          );
      },
    }),
  );
};

const framedOnlyByItself = (response: HttpServerResponse.HttpServerResponse) => {
  const policy = response.headers["content-security-policy"];
  return response.pipe(
    HttpServerResponse.setHeader("x-frame-options", "SAMEORIGIN"),
    HttpServerResponse.setHeader(
      "content-security-policy",
      policy === undefined || policy === ""
        ? "frame-ancestors 'self'"
        : `${policy}, frame-ancestors 'self'`,
    ),
  );
};

const fromAnotherSite = (request: {
  readonly method: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}) =>
  request.headers["sec-fetch-site"] === "same-site" &&
  !(request.method === "GET" && request.headers["sec-fetch-mode"] === "navigate");

const hopHeaders = [
  "authorization",
  "cookie",
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
  "expect",
];

export const e2eRequestHeader = (name: string): Effect.Effect<boolean, never, Request> =>
  Effect.gen(function* () {
    const environment = yield* Config.String("EXECUTOR_ENVIRONMENT").pipe(Config.withDefault(""));
    if (environment !== "e2e") return false;
    const request = yield* HttpServerRequest.HttpServerRequest;
    return request.headers[name] === "1";
  }).pipe(Effect.orElseSucceed(() => false));

export const TODAY_READ_FAILS_FOR_TEST = "x-executor-test-today-read-fails";
export const APPS_HOST_READ_FAILS_FOR_TEST = "x-executor-test-apps-host-read-fails";

export const versionedInToday =
  (
    executor: Executor,
    failsForTest: Effect.Effect<boolean, never, Request> = Effect.succeed(false),
  ) =>
  (app: string): Effect.Effect<boolean | undefined, never, Request> =>
    Effect.flatMap(failsForTest, (fails) =>
      fails
        ? Effect.fail(new Error("The read of today's app failed for the test"))
        : executor.apps.get({ app: AppId.make(app) }),
    ).pipe(
      Effect.map((found): boolean | undefined => found.activeVersion !== null),
      Effect.orElseSucceed(() => undefined),
    );

export const appsHostForwarder =
  (executor: Executor, access: AppAddressAccess) =>
  <E, R>(today: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) => {
    const plane = appsHostPlane(executor);
    if (plane === undefined)
      throw new Error(
        "The app address router was given an Executor without the app host: wrap it with withAppsHost first.",
      );
    const pages = plane.pages;
    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const refused = yield* access.check.pipe(Effect.flip, Effect.option);
      if (Option.isSome(refused) && request.headers.origin !== undefined) return yield* today;
      const app = yield* access.app;
      if (app === undefined) return yield* today;
      const versioned: boolean | undefined = yield* access.versioned(app);
      if (versioned === true) return yield* today;
      const pathname = new URL(request.url, "http://app.internal").pathname;
      const opening = request.method === "GET" && isNavigation(request);
      const orNotice = (notice: PageNotice, answer: HttpServerResponse.HttpServerResponse) =>
        opening ? noticeResponse(notice, answer.status) : answer;
      const active = yield* Effect.flatMap(
        e2eRequestHeader(APPS_HOST_READ_FAILS_FOR_TEST),
        (fails) =>
          fails
            ? Effect.fail(new Error("The app host's read failed for the test"))
            : plane.active(app),
      ).pipe(Effect.result);
      if (active._tag === "Failure") {
        if (versioned === undefined || !servedByAppHost(pathname)) return yield* today;
        yield* Effect.logWarning("The app host could not be asked for an app's page", {
          app,
          reason: String(active.failure),
        });
        return access.respond(
          orNotice(
            APP_NOT_OPENED,
            HttpServerResponse.text("This app can't be opened right now. Try again in a moment.", {
              status: 503,
              headers: { "retry-after": "5" },
            }),
          ),
        );
      }
      const deployment = active.success;
      if (deployment === undefined) return yield* today;
      const refusal = (answer: HttpServerResponse.HttpServerResponse) =>
        orNotice(answer.status === 403 ? APP_NOT_AVAILABLE : APP_NOT_OPENED, answer);
      if (versioned === undefined)
        return access.respond(orNotice(APP_NOT_OPENED, HttpServerResponse.empty({ status: 503 })));
      if (request.headers["service-worker"] !== undefined)
        return access.respond(
          HttpServerResponse.jsonUnsafe(
            {
              _tag: "ServiceWorkerRefused",
              message:
                "An app's address does not serve a service worker: its address can later belong to another app, and a worker would outlive this one in the browser.",
            },
            { status: 403 },
          ),
        );
      const manifest =
        pages === undefined
          ? Option.none()
          : yield* pages.store.manifest(app, deployment.build).pipe(Effect.orDie);
      const route: PageRoute = routePageRequest(
        { method: request.method, pathname, headers: request.headers },
        Option.isSome(manifest)
          ? {
              files: new Set(manifest.value.files),
              immutable: new Set(manifest.value.immutable ?? []),
            }
          : undefined,
        deployment.public_paths,
      );
      if (route.kind === "reserved" || (route.kind !== "host" && access.reserved(pathname)))
        return yield* today;
      return yield* Effect.gen(function* () {
        if (route.kind === "refused")
          return access.respond(
            HttpServerResponse.empty({ status: route.status, headers: { allow: "GET, HEAD" } }),
          );
        if (route.public && pages?.rateLimit !== undefined) {
          const admission = yield* pages.rateLimit.admit({
            app,
            address: Option.getOrElse(request.remoteAddress, () => "unknown"),
            method: request.method,
          });
          if (!admission.admitted)
            return access.respond(
              HttpServerResponse.jsonUnsafe(
                { _tag: "RateLimited", retryAfterSeconds: admission.retryAfterSeconds },
                { status: 429, headers: { "retry-after": String(admission.retryAfterSeconds) } },
              ),
            );
        }
        const conditions = {
          ifNoneMatch: request.headers["if-none-match"],
          range: request.headers["range"],
          ifRange: request.headers["if-range"],
        };
        const serveFile = (file: string, cache: CachePolicy, isPublic: boolean) =>
          Effect.gen(function* () {
            const stored =
              pages === undefined
                ? Option.none()
                : yield* pages.store.read(app, deployment.build, file).pipe(Effect.orDie);
            const bytes =
              opening && isDocument(file) ? Option.map(stored, withFailureNotice) : stored;
            if (Option.isNone(bytes))
              return access.respond(HttpServerResponse.empty({ status: 404 }));
            return access
              .respond(
                HttpServerResponse.fromWeb(
                  pageFileResponse(file, bytes.value, cache, request.method, conditions),
                ),
              )
              .pipe(HttpServerResponse.setHeader("cache-control", cacheHeader(cache, isPublic)));
          });
        if (route.kind === "host" && route.path === "session") {
          if (refused._tag === "Some") return access.respond(refused.value);
          const caller = yield* access.caller.pipe(Effect.result);
          if (caller._tag === "Failure") return access.respond(caller.failure);
          return access.respond(
            caller.success === undefined
              ? HttpServerResponse.jsonUnsafe({ _tag: "NotSignedIn" }, { status: 401 })
              : HttpServerResponse.jsonUnsafe(caller.success),
          );
        }
        if (route.kind === "host" && route.path === "accountLink") {
          const accountLink = appsHostAccountLink(executor);
          if (accountLink === undefined)
            return access.respond(HttpServerResponse.empty({ status: 404 }));
          const site = request.headers["sec-fetch-site"];
          if (
            request.method !== "GET" ||
            request.headers["sec-fetch-mode"] !== "navigate" ||
            (site !== "same-origin" && site !== "none")
          )
            return access.respond(
              HttpServerResponse.text(
                "Open this page from the app itself or by following a link to it, not from another app or site.",
                { status: 403, headers: { "cache-control": "no-store" } },
              ),
            );
          if (refused._tag === "Some") return access.respond(refused.value);
          const person = yield* access.caller.pipe(Effect.result);
          if (person._tag === "Failure") return access.respond(person.failure);
          if (person.success === undefined) return access.respond(yield* access.signIn);
          return access.respond(
            yield* accountLink
              .start({
                app,
                caller: person.success,
                url: new URL(request.url, "http://app.internal"),
              })
              .pipe(Effect.orDie),
          );
        }
        const keptPath =
          route.kind === "app"
            ? keptAssetPath({ method: request.method, pathname, headers: request.headers })
            : undefined;
        const kept =
          keptPath !== undefined && pages !== undefined
            ? yield* pages.store.readKept(app, keptPath).pipe(Effect.orDie)
            : Option.none();
        const keptPublic = Option.isSome(kept) && kept.value.publicAssets;
        const open = route.public || keptPublic;
        if (!open && refused._tag === "Some") return access.respond(refusal(refused.value));
        if (!open && fromAnotherSite(request))
          return access.respond(
            HttpServerResponse.jsonUnsafe({ _tag: "UiForbidden" }, { status: 403 }),
          );
        const caller = open ? undefined : yield* access.caller.pipe(Effect.result);
        if (caller !== undefined && caller._tag === "Failure")
          return access.respond(refusal(caller.failure));
        if (!open && (caller === undefined || caller.success === undefined))
          return access.respond(yield* access.signIn);
        if (route.kind === "file") return yield* serveFile(route.file, route.cache, route.public);
        const privateKeptReader =
          Option.isSome(kept) && !keptPublic && caller === undefined
            ? yield* access.caller.pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
        const keptReadable =
          keptPublic ||
          caller !== undefined ||
          (privateKeptReader !== undefined && refused._tag === "None" && !fromAnotherSite(request));
        if (keptPath !== undefined && Option.isSome(kept) && keptReadable)
          return access
            .respond(
              HttpServerResponse.fromWeb(
                pageFileResponse(
                  keptPath,
                  kept.value.bytes,
                  cachePolicy(keptPath, kept.value.contentAddressed),
                  request.method,
                  conditions,
                ),
              ),
            )
            .pipe(
              HttpServerResponse.setHeader(
                "cache-control",
                cacheHeader(
                  cachePolicy(keptPath, kept.value.contentAddressed),
                  kept.value.publicAssets,
                ),
              ),
            );
        if (route.kind === "host") {
          if (route.path === "menubar" && Option.isSome(manifest) && manifest.value.menubar)
            return yield* serveFile("menubar.html", "no-store", false);
          if (route.path === "icon" && Option.isSome(manifest) && manifest.value.icon !== null)
            return yield* serveFile(manifest.value.icon, "revalidate", route.public);
          if (route.path === "changes" && !fromTheAppsOwnPage(request))
            return access.respond(
              HttpServerResponse.text(
                "The app's change stream opens only from the app's own page.",
                { status: 403, headers: { "cache-control": "no-store" } },
              ),
            );
          if (route.path === "changes" && pages !== undefined) {
            const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
            const running = yield* plane.host.pipe(Effect.orDie);
            return access.respond(HttpServerResponse.fromWeb(running.changes(app, web.signal)));
          }
          return access.respond(HttpServerResponse.empty({ status: 404 }));
        }
        const incoming = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
        const eventsMethod =
          deployment.mcp_path !== null && pathname === deployment.mcp_path
            ? eventsMethodOf(incoming)
            : undefined;
        if (eventsMethod !== undefined)
          return access.respond(
            HttpServerResponse.fromWeb(
              yield* refuseAppEvents(
                incoming,
                "Event subscriptions are not held at an app's own address. Subscribe through Executor's MCP endpoint, /mcp, with an authorised connection.",
              ),
            ),
          );
        const headers = new Headers(incoming.headers);
        headers.delete(AUTHORIZATION_WITHHELD_HEADER);
        const authorization = incoming.headers.get("authorization");
        for (const name of hopHeaders) headers.delete(name);
        const length = incoming.headers.get("content-length");
        const declared =
          length !== null &&
          /^\d{1,15}$/u.test(length) &&
          incoming.headers.get("transfer-encoding") === null
            ? Number(length)
            : undefined;
        if (declared !== undefined) headers.set("content-length", String(declared));
        const ownCredential =
          authorization !== null &&
          (executorCredential(authorization) ||
            access.platformCredential?.(authorization) === true);
        if (route.public && authorization !== null && !ownCredential)
          headers.set("authorization", authorization);
        if (route.public && ownCredential) headers.set(AUTHORIZATION_WITHHELD_HEADER, "1");
        if (route.public && ownCredential)
          yield* Effect.logWarning(
            "An Executor credential sent to an app's public path was not passed to the app",
            { app, path: pathname },
          );
        const forwarded = new globalThis.Request(incoming.url, {
          method: incoming.method,
          headers,
          signal: incoming.signal,
          ...(incoming.body === null
            ? {}
            : {
                body: declared === undefined ? incoming.body : exactly(incoming.body, declared),
                duplex: "half",
              }),
        } as RequestInit);
        const unreachable = (reason: "HostNotRunning" | "AppDidNotAnswer", cause: string) =>
          Effect.logError("A request to an app's address could not reach the app", {
            app,
            method: request.method,
            path: pathname,
            reason,
            cause,
          }).pipe(
            Effect.as(
              access.respond(
                orNotice(
                  APP_NOT_ANSWERING,
                  HttpServerResponse.jsonUnsafe(
                    {
                      _tag: "AppUnreachable",
                      reason,
                      message:
                        reason === "HostNotRunning"
                          ? "This request could not reach the app: the app host is not running. Try again shortly."
                          : "This request could not reach the app: the app did not answer. Try again shortly.",
                    },
                    { status: 502 },
                  ),
                ),
              ),
            ),
          );
        const running = yield* plane.host.pipe(Effect.exit);
        if (Exit.isFailure(running))
          return yield* unreachable("HostNotRunning", Cause.pretty(running.cause));
        const answered = yield* running.value
          .call(app, forwarded, caller?._tag === "Success" ? caller.success : undefined)
          .pipe(Effect.exit);
        if (Exit.isFailure(answered))
          return yield* unreachable("AppDidNotAnswer", Cause.pretty(answered.cause));
        const response = answered.value;
        if (response.headers.get(HOST_FAILURE_HEADER) !== null) {
          const failed = yield* Effect.promise(() => response.text().catch(() => ""));
          yield* Effect.logError("The app host failed a request to an app's address", {
            app,
            method: request.method,
            path: pathname,
            cause: failed,
          });
          return access.respond(
            orNotice(
              APP_NOT_ANSWERING,
              HttpServerResponse.jsonUnsafe(
                {
                  _tag: "AppHostFailed",
                  message:
                    "The app host failed this request. Its cause is in the app's records. Try again shortly.",
                },
                { status: 502 },
              ),
            ),
          );
        }
        yield* Effect.annotateCurrentSpan({
          "executor.app_address.answered_by": "app",
          "executor.app_address.app_status": response.status,
        });
        if (response.status >= 500)
          yield* Effect.logWarning(
            "The app answered a request to its address with a server error",
            {
              app,
              method: request.method,
              path: pathname,
              status: response.status,
            },
          );
        if (
          indexOnlyAfterTheAppHasNoRouteSoAppHtmlRoutesWin(route, response.status) &&
          route.kind === "app" &&
          (!open || route.fallbackPublic)
        ) {
          yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
          return yield* serveFile("index.html", "no-store", route.fallbackPublic);
        }
        const forwardedAnswer = access.respond(
          HttpServerResponse.fromWeb(hostOnlyCookies(response)),
        );
        return route.public && ownCredential
          ? HttpServerResponse.setHeader(
              forwardedAnswer,
              "x-executor-authorization-withheld",
              "The Authorization header held an Executor credential, so the app did not receive it.",
            )
          : forwardedAnswer;
      }).pipe(
        Effect.map(framedOnlyByItself),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) || Cause.hasFails(cause)
            ? Effect.failCause(cause)
            : Effect.logError("An app's address could not answer a request", {
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.as(
                  orNotice(
                    APP_NOT_OPENED,
                    HttpServerResponse.jsonUnsafe(
                      {
                        _tag: "AppAddressFailed",
                        message:
                          "Executor could not answer this request for the app; its log says why.",
                      },
                      { status: 500, headers: { "cache-control": "no-store" } },
                    ),
                  ),
                ),
              ),
        ),
      );
    });
  };
