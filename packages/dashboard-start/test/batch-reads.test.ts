import { createServer } from "node:http";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { isConnectionFailure } from "@executor-js/utils/connection-failure";
import { Arbitrary, Cause, Effect, Exit, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { TestClock } from "effect/testing";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { batchReads } from "../src/implementation/batch-browser.ts";
import declarations from "./batch-reads.verifies.ts";

const api = HttpApi.make("reads").add(
  HttpApiGroup.make("items").add(
    HttpApiEndpoint.get("item", "/items/:id", {
      params: { id: Schema.String },
      success: Schema.String,
    }),
  ),
);

const Ending = Schema.Literals(["cut", "unanswered", "ended", "malformed", "refused"]);

const batchHost = Effect.acquireRelease(
  Effect.promise(async () => {
    const plan: { answered: number; ending: typeof Ending.Type } = { answered: 0, ending: "ended" };
    const server = createServer((request, response) => {
      const lines = Array.from(
        { length: plan.answered },
        (_, id) => `${JSON.stringify({ id, status: 200, text: JSON.stringify(`item ${id}`) })}\n`,
      ).join("");
      request.resume();
      request.on("end", () => {
        if (plan.ending === "unanswered") {
          request.socket.destroy();
          return;
        }
        response.writeHead(plan.ending === "refused" ? 503 : 200, {
          "content-type": "application/json",
        });
        response.flushHeaders();
        response.write(lines === "" ? " " : lines, () => {
          if (plan.ending === "cut") request.socket.destroy();
          else response.end(plan.ending === "malformed" ? "not an answer\n" : "");
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("The host has no port");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
      value: { location: { origin } },
      configurable: true,
    });
    return { plan, server, origin, page };
  }),
  ({ server, page }) =>
    Effect.promise(async () => {
      if (page === undefined) Reflect.deleteProperty(globalThis, "window");
      else Object.defineProperty(globalThis, "window", page);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }),
);

tests(declarations, {
  "lost-reply-is-a-lost-connection": property(
    {
      reads: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 }))),
      answered: Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 }))),
      ending: Arbitrary.schema(Ending),
    },
    ({ reads, answered, ending }, { setup }) =>
      Effect.gen(function* () {
        const arrives =
          ending === "refused" || ending === "unanswered" ? 0 : Math.min(answered, reads - 1);
        Object.assign(setup.plan, { answered: arrives, ending });
        const network = yield* HttpClient.HttpClient;
        const client = batchReads(api)(
          network.pipe(
            HttpClient.mapRequest((request) =>
              request.url.startsWith("/")
                ? HttpClientRequest.prependUrl(request, setup.origin)
                : request,
            ),
          ),
        );
        const results = yield* Effect.all(
          Array.from({ length: reads }, (_, id) =>
            client.get(`${setup.origin}/items/${id}`).pipe(
              Effect.flatMap((response) => response.json),
              Effect.exit,
            ),
          ),
          { concurrency: "unbounded" },
        );
        const lost = ending === "cut" || ending === "unanswered";
        for (const [id, result] of results.entries()) {
          if (id < arrives) {
            expect(result).toEqual(Exit.succeed(`item ${id}`));
            continue;
          }
          const failure = Exit.isFailure(result) ? Cause.squash(result.cause) : undefined;
          expect(HttpClientError.isHttpClientError(failure)).toBe(true);
          expect(isConnectionFailure(failure)).toBe(lost);
        }
      }).pipe(Effect.provide(FetchHttpClient.layer), TestClock.withLive),
    { setup: batchHost },
  ),
});
