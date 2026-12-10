import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { requestTiming } from "@executor-js/telemetry/http";
import { siteFiles, sitePages, matchesSitePattern } from "./contracts/site-paths.ts";
import { staticDocument } from "./implementation/homepage.ts";
import { withListingMeta, withListingUrl } from "./implementation/listing-page.ts";
import {
  isListingPagePath,
  listingFallbackUrl,
  listingRedirectResponse,
  listingRoute,
  makeWarmCardTracker,
  planListingPage,
} from "./implementation/public-listing.ts";
import { Api } from "./infrastructure/api-worker.ts";
import { AppCards } from "./infrastructure/app-cards-worker.ts";
import { Marketing } from "./infrastructure/marketing-worker.ts";
import { cloudSite } from "./infrastructure/site.ts";
import { cloudApiOrigin, productionStage, stageName } from "./infrastructure/stage.ts";
import { cloudObservability } from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { identityBindings } from "./infrastructure/release.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { buildReportPath } from "./contracts/release.ts";
import { extendBuildReport, workerIdentity } from "./implementation/worker-identity.ts";

const Environment = Schema.Struct({ EXECUTOR_API_ORIGIN: Schema.String });
const Binding = Schema.declare(
  (value): value is { readonly fetch: (request: Request) => Promise<Response> } =>
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function",
);

const isHtmlResponse = (response: HttpServerResponse.HttpServerResponse) =>
  (response.headers["content-type"] ?? "").toLowerCase().includes("text/html");

export default Marketing.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    const site = yield* cloudSite;
    return {
      ...(yield* workerCode("Marketing", import.meta.url, workerBuild("marketing"))),
      ...(Option.getOrUndefined(yield* stageName) === productionStage
        ? { name: "executor-next-marketing-v2" }
        : {}),
      workersDev: false,
      env: {
        ...(yield* identityBindings("Marketing")),
        EXECUTOR_API_ORIGIN: yield* cloudApiOrigin.pipe(Effect.orDie),
      },
      ...(yield* cloudObservability),
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      assets: {
        directory: site.outdir,
        hash: site.hash.output,
        htmlHandling: "none",
        notFoundHandling: "none",
        runWorkerFirst: true,
      },
    };
  }),
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(Api);
    yield* Cloudflare.Workers.bindWorker(AppCards);
    const identity = yield* workerIdentity;
    const warmTracker = makeWarmCardTracker();
    return {
      fetch: Effect.gen(function* () {
        const environment = yield* Cloudflare.WorkerEnvironment;
        const api = yield* Schema.decodeUnknownEffect(Binding)(environment[Api.LogicalId]).pipe(
          Effect.orDie,
        );
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.originalUrl);
        const path = url.pathname;
        const read = request.method === "GET" || request.method === "HEAD";
        if (read && path === "/") return yield* staticDocument("/index.html").pipe(requestTiming);
        const listing = read ? listingRoute(path) : Option.none();
        if (Option.isSome(listing) && listing.value.card) {
          const cards = yield* Schema.decodeUnknownEffect(Binding)(
            environment[AppCards.LogicalId],
          ).pipe(Effect.orDie);
          const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
          return HttpServerResponse.fromWeb(yield* Effect.promise(() => cards.fetch(web)));
        }
        if (Option.isSome(listing)) {
          const { EXECUTOR_API_ORIGIN: origin } = yield* Schema.decodeUnknownEffect(Environment)(
            environment,
          ).pipe(Effect.orDie);
          const plan = yield* planListingPage(
            { api, origin },
            { method: request.method, url, name: listing.value.name },
            warmTracker,
          );
          if ("warm" in plan && plan.warm !== undefined) {
            const warm = plan.warm;
            const cards = yield* Schema.decodeUnknownEffect(Binding)(
              environment[AppCards.LogicalId],
            ).pipe(Effect.orDie);
            const execution = yield* Cloudflare.WorkerExecutionContext;
            yield* execution.waitUntil(
              Effect.tryPromise(() =>
                cards.fetch(new Request(warm.url, { method: "GET" })).then(async (response) => {
                  await response.body?.cancel();
                  if (!response.ok) warmTracker.release(warm.key, warm.token);
                }),
              ).pipe(
                Effect.catch(() =>
                  Effect.sync(() => {
                    warmTracker.release(warm.key, warm.token);
                  }),
                ),
              ),
            );
          }
          if (plan.kind === "redirect") return listingRedirectResponse(plan.location);
          const page = yield* staticDocument(undefined, { revalidated: false }).pipe(requestTiming);
          if (page.status !== 404) {
            if (page.status !== 200 || !isHtmlResponse(page)) return page;
            return HttpServerResponse.fromWeb(
              plan.kind === "rewrite-meta"
                ? withListingMeta(HttpServerResponse.toWeb(page), plan.meta)
                : withListingUrl(HttpServerResponse.toWeb(page), plan.canonical),
            );
          }
        } else if (read && isListingPagePath(path)) {
          const page = yield* staticDocument(undefined, { revalidated: false }).pipe(requestTiming);
          if (page.status !== 404) {
            if (page.status !== 200 || !isHtmlResponse(page)) return page;
            return HttpServerResponse.fromWeb(
              withListingUrl(HttpServerResponse.toWeb(page), listingFallbackUrl(url)),
            );
          }
        } else if (
          read &&
          [...sitePages, ...siteFiles].some((pattern) => matchesSitePattern(pattern, path))
        ) {
          const response = yield* staticDocument().pipe(requestTiming);
          if (response.status !== 404) return response;
        }
        const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
        const response = yield* Effect.promise(() => api.fetch(web));
        if (read && path === buildReportPath)
          return yield* extendBuildReport(response, { Marketing: identity });
        return HttpServerResponse.fromWeb(response);
      }),
    };
  }),
);
