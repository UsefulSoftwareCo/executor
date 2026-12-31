import { cachedAppCopyControl } from "./contracts/cached-copies.ts";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpServerRequest, HttpServerResponse } from "effect/http";
import { requestTiming } from "@executor-js/telemetry/http";
import { iconProblem } from "./implementation/app-card-icon.ts";
import {
  ListingUnavailable,
  listingDisplay,
  listingRoute,
  profileRoute,
  publisherCard,
  publisherRevision,
  readListing,
  readListingIcon,
  readPublisher,
  type RegistryReader,
  type ServiceBinding,
} from "./implementation/public-listing.ts";
import { Api } from "./infrastructure/api-worker.ts";
import { AppCards } from "./infrastructure/app-cards-worker.ts";
import { cloudApiOrigin } from "./infrastructure/stage.ts";
import { cloudObservability } from "./infrastructure/telemetry.ts";
import { workerBuild } from "./infrastructure/worker-build.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";

const Environment = Schema.Struct({ EXECUTOR_API_ORIGIN: Schema.String });
const Binding = Schema.declare(
  (value): value is ServiceBinding =>
    typeof value === "object" &&
    value !== null &&
    "fetch" in value &&
    typeof value.fetch === "function",
);

const cardDesignRevision = 2;
const publisherCardDesignRevision = 2;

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

const registryReader = Effect.gen(function* () {
  const environment = yield* Cloudflare.WorkerEnvironment;
  const { EXECUTOR_API_ORIGIN: origin } = yield* Schema.decodeUnknownEffect(Environment)(
    environment,
  ).pipe(Effect.orDie);
  const api = yield* Schema.decodeUnknownEffect(Binding)(environment[Api.LogicalId]).pipe(
    Effect.orDie,
  );
  return { api, origin } satisfies RegistryReader;
});

const drawCard = (draw: () => Promise<Uint8Array>) =>
  Effect.tryPromise({ try: draw, catch: () => new CardUnavailable() }).pipe(
    Effect.withSpan("site.app_card.render"),
  );

const cachedCard = <E, R>(key: string, draw: Effect.Effect<Uint8Array, E, R>) =>
  Effect.gen(function* () {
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
    if (Option.isSome(cached)) return new Uint8Array(cached.value);
    const drawn = yield* draw;
    if (Option.isSome(cache))
      yield* cacheStep("write", () =>
        cache.value.put(
          key,
          new Response(new Uint8Array(drawn), {
            headers: {
              "content-type": "image/png",
              "cache-control": cachedAppCopyControl,
            },
          }),
        ),
      );
    return drawn;
  });

const pngResponse = (png: Uint8Array, versioned: boolean) =>
  HttpServerResponse.uint8Array(png, {
    contentType: "image/png",
    headers: {
      "cache-control": versioned ? "public, max-age=86400" : "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });

export default AppCards.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("AppCards", import.meta.url, workerBuild("app-cards"))),
      workersDev: false,
      ...(yield* cloudObservability),
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      env: {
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
        const listing = listingRoute(url.pathname);
        const profile = profileRoute(url.pathname);
        const read = request.method === "GET" || request.method === "HEAD";
        if (read && Option.isSome(listing) && listing.value.card) {
          const reader = yield* registryReader;
          const found = yield* readListing(reader, listing.value.name);
          if (Option.isNone(found)) return unavailable(404, "No app is published under this name.");
          const published = found.value;
          const icon = yield* readListingIcon(reader, published).pipe(
            Effect.provide(FetchHttpClient.layer),
          );
          const card = {
            ...listingDisplay(published),
            description: published.description,
            icon: Option.getOrUndefined(icon),
          };
          const problem = iconProblem(card.icon);
          const png = yield* cachedCard(
            `https://app-cards.internal/${cardDesignRevision}/${encodeURIComponent(published.name)}/${published.cid}/${yield* digest(card.icon ?? "")}`,
            Effect.gen(function* () {
              if (problem !== undefined)
                yield* Effect.logWarning("App card draws its initial in place of the icon", {
                  problem,
                });
              return yield* drawCard(() =>
                import("./implementation/app-card.ts").then(({ renderAppCard }) =>
                  renderAppCard(card),
                ),
              );
            }),
          );
          return pngResponse(png, url.searchParams.get("v") === published.cid);
        }
        if (read && Option.isSome(profile) && profile.value.card) {
          const reader = yield* registryReader;
          const handle = profile.value.handle;
          const listings = yield* readPublisher(reader, handle);
          if (listings.length === 0)
            return unavailable(404, "No apps are published under this handle.");
          const summary = publisherCard(handle, listings);
          const apps = yield* Effect.forEach(
            summary.apps,
            ({ listing: app, title }) =>
              readListingIcon(reader, app).pipe(
                Effect.provide(FetchHttpClient.layer),
                Effect.catchTag("ListingUnavailable", (error) =>
                  Effect.logWarning(
                    "Publisher card draws an app's initial: its icon is unavailable",
                    {
                      status: error.status,
                    },
                  ).pipe(Effect.as(Option.none<string>())),
                ),
                Effect.map((icon) => ({ title, icon: Option.getOrUndefined(icon) })),
              ),
            { concurrency: 4 },
          );
          const card = { handle: summary.handle, kind: summary.kind, count: summary.count, apps };
          const revision = publisherRevision(listings);
          const png = yield* cachedCard(
            `https://app-cards.internal/publisher/${publisherCardDesignRevision}/${encodeURIComponent(handle)}/${revision}/${yield* digest(apps.map((app) => app.icon ?? "").join("\n"))}`,
            drawCard(() =>
              import("./implementation/app-card.ts").then(({ renderPublisherCard }) =>
                renderPublisherCard(card),
              ),
            ),
          );
          return pngResponse(png, url.searchParams.get("v") === revision);
        }
        return unavailable(404, "Not found.");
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
