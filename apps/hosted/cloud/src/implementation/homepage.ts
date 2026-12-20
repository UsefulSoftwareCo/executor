import { WorkerEnvironment } from "alchemy/Cloudflare";
import { Effect, Predicate, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { homepageResponse } from "./homepage-response.ts";

const StaticAssets = Schema.declare(
  (value): value is { readonly fetch: (request: Request) => Promise<Response> } =>
    Predicate.isObject(value) && "fetch" in value && typeof value.fetch === "function",
);

class HomepageUnavailable extends Schema.TaggedError<HomepageUnavailable>()(
  "HomepageUnavailable",
  {},
) {}

const conditionalHeaders = ["if-none-match", "if-modified-since"];

export const staticDocument = (entry?: string, { revalidated = true } = {}) =>
  Effect.gen(function* () {
    const env = yield* WorkerEnvironment;
    const assets = yield* Schema.decodeUnknownEffect(StaticAssets)(env.ASSETS).pipe(Effect.orDie);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const web = yield* HttpServerRequest.toWeb(request).pipe(
      Effect.mapError(() => new HomepageUnavailable()),
    );
    const url = entry === undefined ? new URL(web.url) : new URL(entry, web.url);
    const asset = new Request(url, web);
    if (!revalidated) for (const header of conditionalHeaders) asset.headers.delete(header);
    const response = yield* Effect.tryPromise({
      try: () => assets.fetch(asset),
      catch: () => new HomepageUnavailable(),
    });
    return HttpServerResponse.fromWeb(response, { raw: true });
  }).pipe(
    Effect.catchTag("HomepageUnavailable", () =>
      Effect.succeed(
        HttpServerResponse.text("Unable to load this page.", {
          status: 503,
          headers: { "cache-control": "no-store" },
        }),
      ),
    ),
  );

export const homepage = <E, R>(
  cookiePrefix: string,
  dashboard: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => homepageResponse(cookiePrefix, staticDocument("/index.html"), dashboard);
