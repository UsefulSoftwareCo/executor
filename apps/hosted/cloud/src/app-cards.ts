import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpServerRequest, HttpServerResponse } from "effect/http";
import { requestTiming } from "@executor-js/telemetry/http";
import { iconProblem } from "./implementation/app-card-icon.ts";
import {
  ListingUnavailable,
  listingDisplay,
  listingRoute,
  readListing,
  readListingIcon,
  type ServiceBinding,
} from "./implementation/public-listing.ts";
import { Api } from "./infrastructure/api-worker.ts";
import { AppCards } from "./infrastructure/app-cards-worker.ts";
import { cloudApiOrigin } from "./infrastructure/stage.ts";
import { cloudObservability } from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { identityBindings } from "./infrastructure/release.ts";

const Environment = Schema.Struct({ EXECUTOR_API_ORIGIN: Schema.String });
const Binding = Schema.declare(
  (value): value is ServiceBinding =>
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function",
);

const cardDesignRevision = 1;

class CardUnavailable extends Schema.TaggedError<CardUnavailable>()("CardUnavailable", {}) {}

const cacheStep = <A>(step: "open" | "read" | "write", run: () => Promise<A>) =>
  Effect.tryPromise(run).pipe(
    Effect.map(Option.some),
    Effect.catch(() =>
      Effect.logWarning("App card cache step failed; the card is drawn without it", { step }).pipe(
        Effect.as(Option.none<A>()),
      ),
    ),
  );

const digest = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((hash) =>
      Array.from(new Uint8Array(hash).slice(0, 8), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
    ),
  );

const unavailable = (status: number, text: string) =>
  HttpServerResponse.text(text, { status, headers: { "cache-control": "no-store" } });

export default AppCards.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("AppCards", import.meta.url, workerBuild("app-cards"))),
      workersDev: false,
      ...(yield* cloudObservability),
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      env: {
        ...(yield* identityBindings("AppCards")),
        EXECUTOR_API_ORIGIN: yield* cloudApiOrigin.pipe(Effect.orDie),
      },
    };
  }),
  Effect.gen(function* () {
    yield* Cloudflare.Workers.bindWorker(Api);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.originalUrl);
        const route = listingRoute(url.pathname);
        if (
          (request.method !== "GET" && request.method !== "HEAD") ||
          Option.isNone(route) ||
          !route.value.card
        )
          return unavailable(404, "Not found.");
        const environment = yield* Cloudflare.WorkerEnvironment;
        const { EXECUTOR_API_ORIGIN: origin } = yield* Schema.decodeUnknownEffect(Environment)(
          environment,
        ).pipe(Effect.orDie);
        const api = yield* Schema.decodeUnknownEffect(Binding)(environment[Api.LogicalId]).pipe(
          Effect.orDie,
        );
        const reader = { api, origin };
        const found = yield* readListing(reader, route.value.name);
        if (Option.isNone(found)) return unavailable(404, "No app is published under this name.");
        const listing = found.value;
        const icon = yield* readListingIcon(reader, listing).pipe(
          Effect.provide(FetchHttpClient.layer),
        );
        const card = {
          ...listingDisplay(listing),
          description: listing.description,
          icon: Option.getOrUndefined(icon),
        };
        const key = `https://app-cards.internal/${cardDesignRevision}/${encodeURIComponent(listing.name)}/${listing.cid}/${yield* digest(card.icon ?? "")}`;
        const cache = yield* cacheStep("open", () => caches.open("executor-app-cards-v1"));
        const hit = Option.isNone(cache)
          ? Option.none()
          : Option.flatMap(
              yield* cacheStep("read", () => cache.value.match(key)),
              Option.fromNullishOr,
            );
        yield* Effect.annotateCurrentSpan(
          "executor.app_card.cache",
          Option.isSome(hit) ? "hit" : "miss",
        );
        const cached = Option.isNone(hit)
          ? Option.none()
          : yield* cacheStep("read", () => hit.value.arrayBuffer());
        const png = Option.isSome(cached)
          ? new Uint8Array(cached.value)
          : yield* Effect.gen(function* () {
              const problem = iconProblem(card.icon);
              if (problem !== undefined)
                yield* Effect.logWarning("App card draws its initial in place of the icon", {
                  problem,
                });
              const drawn = yield* Effect.tryPromise({
                try: () =>
                  import("./implementation/app-card.ts").then(({ renderAppCard }) =>
                    renderAppCard(card),
                  ),
                catch: () => new CardUnavailable(),
              }).pipe(Effect.withSpan("site.app_card.render"));
              if (Option.isSome(cache))
                yield* cacheStep("write", () =>
                  cache.value.put(
                    key,
                    new Response(new Uint8Array(drawn), {
                      headers: {
                        "content-type": "image/png",
                        "cache-control": "public, max-age=31536000",
                      },
                    }),
                  ),
                );
              return drawn;
            });
        return HttpServerResponse.uint8Array(png, {
          contentType: "image/png",
          headers: {
            "cache-control":
              url.searchParams.get("v") === listing.cid
                ? "public, max-age=86400"
                : "public, max-age=300",
            "x-content-type-options": "nosniff",
          },
        });
      }).pipe(
        Effect.catchTags({
          ListingUnavailable: (error: ListingUnavailable) =>
            Effect.logError("App card listing read failed", { status: error.status }).pipe(
              Effect.as(unavailable(503, "This app's card is unavailable. Try again.")),
            ),
          CardUnavailable: () =>
            Effect.logError("App card drawing failed").pipe(
              Effect.as(unavailable(503, "This app's card is unavailable. Try again.")),
            ),
        }),
        requestTiming,
      ),
    };
  }),
);
