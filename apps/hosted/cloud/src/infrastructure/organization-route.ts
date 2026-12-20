import * as Cloudflare from "alchemy/Cloudflare";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  NamedOrganizationsList,
  OwnerId,
  isNamedOrganization,
  namedOwners,
} from "@executor-js/sdk/core";
import { OrganizationRoute, type OrganizationId } from "@executor-js/hosted-server/organization";

export const appsPlatformRoleSetting = "EXECUTOR_APPS_PLATFORM_ROLE";

export const twinBindings = { api: "API_APPS", "app-pages": "APP_PAGES_APPS" } as const;

const RoleVariable = Schema.Struct({
  [appsPlatformRoleSetting]: Schema.optional(Schema.Literals(["front", "twin"])),
});

export const appsPlatformRole = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  return (yield* Schema.decodeUnknownEffect(RoleVariable)(environment).pipe(Effect.orDie))[
    appsPlatformRoleSetting
  ];
});

interface FetcherLike {
  readonly fetch: (request: Request) => Promise<Response>;
}

const isFetcher = (value: unknown): value is FetcherLike =>
  typeof value === "object" &&
  value !== null &&
  "fetch" in value &&
  typeof (value as { readonly fetch: unknown }).fetch === "function";

const answer = (status: number, tag: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ _tag: tag, message }, { status });

const twinUnavailable = answer(
  503,
  "TwinUnavailable",
  "New-format apps are on for this organisation, and the part of Executor that serves them could not be reached. Nothing was done; try again shortly.",
);

const notServedHere = answer(
  404,
  "OrganizationNotServedHere",
  "This part of Executor serves only the organisations new-format apps are on for.",
);

const bufferedAnswerBytes = 8 * 1024 * 1024;

const answeredWhole = (response: Response) => {
  const type = response.headers.get("content-type") ?? "";
  if (
    response.body === null ||
    response.headers.has("set-cookie") ||
    type.startsWith("text/event-stream")
  )
    return false;
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  return Number.isFinite(length)
    ? length <= bufferedAnswerBytes
    : /^application\/([\w.+-]*\+)?json/iu.test(type);
};

const twinAnswer = (response: Response) =>
  answeredWhole(response)
    ? Effect.promise(() => response.arrayBuffer()).pipe(
        Effect.map((body) =>
          HttpServerResponse.uint8Array(new Uint8Array(body), {
            status: response.status,
            statusText: response.statusText,
            headers: Object.fromEntries(
              [...response.headers].filter(([name]) => name !== "content-length"),
            ),
            contentType: response.headers.get("content-type") ?? undefined,
          }),
        ),
      )
    : Effect.succeed(HttpServerResponse.fromWeb(response, { raw: true }));

const forwardTo = (twin: unknown) =>
  Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan("executor.apps_platform.build", "forwarded");
    if (!isFetcher(twin)) {
      yield* Effect.logError("The new-format twin is not bound; refusing, not answering here", {
        "executor.apps_platform.build": "forward-unbound",
      });
      return twinUnavailable;
    }
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request);
    return yield* Effect.tryPromise(() => twin.fetch(web)).pipe(
      Effect.flatMap(twinAnswer),
      Effect.tap(() =>
        Effect.logDebug("Forwarded to the new-format twin").pipe(
          Effect.annotateLogs("executor.apps_platform.build", "forwarded"),
        ),
      ),
      Effect.catch((error) =>
        Effect.logError("The new-format twin could not be reached; refusing", {
          "executor.apps_platform.build": "forward-failed",
          error: String(error),
        }).pipe(Effect.as(twinUnavailable)),
      ),
    );
  }).pipe(Effect.orDie);

export class TwinRouting extends Context.Service<
  TwinRouting,
  {
    readonly role: "front" | "twin" | undefined;
    readonly twins: Readonly<Record<keyof typeof twinBindings, unknown>>;
  }
>()("cloud/TwinRouting") {}

const twinRouting = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  return TwinRouting.of({
    role: yield* appsPlatformRole,
    twins: {
      api: (environment as Record<string, unknown>)[twinBindings.api],
      "app-pages": (environment as Record<string, unknown>)[twinBindings["app-pages"]],
    },
  });
});

export const currentAppsPlatformRole = Effect.gen(function* () {
  return (yield* TwinRouting).role;
});

export const forwardToTwin = (binding: keyof typeof twinBindings) =>
  Effect.gen(function* () {
    return yield* forwardTo((yield* TwinRouting).twins[binding]);
  });

export const organizationRouteLive = (binding: keyof typeof twinBindings) =>
  Layer.effect(
    OrganizationRoute,
    Effect.gen(function* () {
      const named = yield* NamedOrganizationsList;
      if (named.kind === "everyone") return undefined;
      const environment = yield* Cloudflare.WorkerEnvironment;
      const role = yield* appsPlatformRole;
      const twin = (environment as Record<string, unknown>)[twinBindings[binding]];
      return (organization: OrganizationId) => {
        const served = isNamedOrganization(named, organization);
        if (role === "twin")
          return served
            ? Effect.annotateCurrentSpan("executor.apps_platform.build", "twin").pipe(
                Effect.andThen(Effect.logDebug("Answered by the new-format twin")),
                Effect.annotateLogs("executor.apps_platform.build", "twin"),
                Effect.as(undefined),
              )
            : Effect.annotateCurrentSpan("executor.apps_platform.build", "twin-refused").pipe(
                Effect.as(notServedHere),
              );
        if (!served)
          return Effect.annotateCurrentSpan("executor.apps_platform.build", "today").pipe(
            Effect.as(undefined),
          );
        return forwardTo(twin);
      };
    }),
  );

export const sessionPlacement = Effect.gen(function* () {
  const named = yield* NamedOrganizationsList;
  const twin = named.kind === "named" && (yield* appsPlatformRole) === "twin";
  return {
    twin,
    serves: (organization: string) =>
      named.kind === "everyone" || isNamedOrganization(named, organization) === twin,
  };
});

export const namedEventOwners = Effect.gen(function* () {
  const named = yield* NamedOrganizationsList;
  const owners = namedOwners(named);
  if (owners === undefined) return undefined;
  const ids = owners.map((owner) => OwnerId.make(owner));
  return (yield* appsPlatformRole) === "twin" ? { only: ids } : { except: ids };
});

export const namedOrganizationRequests = Effect.gen(function* () {
  const named = yield* NamedOrganizationsList;
  const route = yield* OrganizationRoute;
  const routing = yield* twinRouting;
  if (named.kind === "named") {
    const role = yield* appsPlatformRole;
    yield* role === "front" && route === undefined
      ? Effect.logError(
          "Organisations are named but this front's forward is not in place: named organisations would get today's answers",
          { "executor.apps_platform.build": "forward-missing" },
        )
      : Effect.logInfo("Named organisations are routed", {
          "executor.apps_platform.role": role ?? "none",
          "executor.apps_platform.named": named.ids.length,
        });
  }
  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(NamedOrganizationsList, named),
      Effect.provideService(OrganizationRoute, route),
      Effect.provideService(TwinRouting, routing),
    );
});
