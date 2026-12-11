import { expect } from "@effect/vitest";
import { freshConnectionHttpClient, property, tests } from "@executor-js/lab";
import { CatalogFeed, CatalogFeedSource } from "@executor-js/catalog/contracts";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { startCatalogFeed } from "../src/implementation/catalog-feed.ts";
import declarations from "./catalog-feed.verifies.ts";

const slug = Schema.Literals(["ledger", "journal", "almanac", "weather", "notes-2"]);
const word = Schema.Literals(["Ledger", "Daily notes", "Almanac", "Weather"]);

const read = (url: string, method: "GET" | "POST" | "PUT" | "DELETE" = "GET") =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.make(method)(url));
    return { status: response.status, text: method === "GET" ? yield* response.text : "" };
  }).pipe(Effect.provide(freshConnectionHttpClient), Effect.orDie);

tests(declarations, {
  "speaks-the-product-feed": property(
    {
      apps: Schema.Array(Schema.Struct({ id: slug, name: word, secrets: Schema.Boolean })).check(
        Schema.isBetweenLength(0, 4),
      ),
      method: Schema.Literals(["POST", "PUT", "DELETE"]),
    },
    ({ apps, method }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const unique = [...new Map(apps.map((app) => [app.id, app])).values()];
          const feed = yield* startCatalogFeed;
          yield* feed.publish(
            unique.map((app) => ({
              id: app.id,
              package: app.id,
              name: app.name,
              description: `${app.name} for the lab`,
              ...(app.secrets ? { auth: [{ method: "token", kind: "secrets" as const }] } : {}),
              files: {
                "index.ts": "export default {};\n",
                "package.json": `${JSON.stringify({ name: app.id })}\n`,
              },
            })),
          );
          const index = yield* read(feed.url);
          expect(index.status).toBe(200);
          const decoded = Schema.decodeUnknownSync(Schema.fromJsonString(CatalogFeed))(index.text);
          expect(decoded.apps.map((entry) => entry.id)).toEqual(unique.map((app) => app.id));
          for (const entry of decoded.apps) {
            const source = yield* read(new URL(`apps/${entry.id}.json`, feed.url).href);
            expect(source.status).toBe(200);
            const files = Schema.decodeUnknownSync(Schema.fromJsonString(CatalogFeedSource))(
              source.text,
            );
            expect(files.package).toBe(entry.package);
          }
          expect((yield* read(new URL("apps/absent.json", feed.url).href)).status).toBe(404);
          expect((yield* read(feed.url, method)).status).toBe(405);
          const served = yield* feed.exchanges;
          expect(served.map((exchange) => exchange.method)).toContain(method);
        }),
      ),
    { runs: 20 },
  ),
});
