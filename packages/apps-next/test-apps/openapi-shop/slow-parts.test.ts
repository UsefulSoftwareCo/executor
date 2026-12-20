import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Deferred, Duration, Effect, Exit, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import * as Stored from "../../src/internal/openapi/stored.ts";

const origin = "https://api.parts.example.test";
const documentUrl = (part: string) => `https://docs.parts.example.test/${part}.json`;

const documentOf = (part: string) => ({
  openapi: "3.1.0",
  info: { title: part, version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    [`/${part}`]: {
      get: {
        operationId: `list_${part}`,
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
});

const partOf = (part: string) =>
  OpenApi.tools({
    prefix: part,
    description: `The ${part} API.`,
    source: { url: documentUrl(part) },
    allowedOrigin: origin,
  });

const appOf = ([first, ...others]: readonly [string, ...Array<string>]) =>
  Layer.mergeAll(partOf(first), ...others.map(partOf)).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "parts-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

const listing = (test: Testing.TestApp, call?: Record<string, unknown>) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          ...(call === undefined ? {} : { "x-executor-call": JSON.stringify(call) }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "ada" },
    );
    const answer = (yield* Effect.promise(() => response.json())) as {
      readonly result?: { readonly tools?: ReadonlyArray<{ readonly name: string }> };
      readonly error?: { readonly message: string };
    };
    return {
      tools: (answer.result?.tools ?? []).map((tool) => tool.name),
      error: answer.error?.message ?? "",
    };
  });

it.effect(
  "the parts of a listing load at once, so slow documents cost the slowest, not their sum, and one that fails leaves the others listed",
  () =>
    Effect.gen(function* () {
      const parts = ["alpha", "beta", "gamma", "down"] as const;
      const everyPartAsked = yield* Deferred.make<void>();
      const asked = new Set<string>();
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          const part = new URL(request.url).pathname.slice(1).replace(".json", "");
          asked.add(part);
          if (asked.size === parts.length) yield* Deferred.succeed(everyPartAsked, undefined);
          yield* Deferred.await(everyPartAsked);
          return HttpClientResponse.fromWeb(
            request,
            part === "down"
              ? new Response("down", { status: 503 })
              : Response.json(documentOf(part)),
          );
        }),
      );
      const test = yield* Testing.make(appOf(parts), { http, print: "none" });
      const marked = yield* listing(test, {
        kind: "internal",
        via: "listing",
        readsUnavailableParts: true,
      });
      expect(marked.error).toBe("");
      expect(marked.tools, "each working part is listed, the failed one is marked").toEqual([
        "alpha.list_alpha",
        "beta.list_beta",
        "gamma.list_gamma",
        "down.unavailable",
      ]);
      const plain = yield* listing(test);
      expect(plain.tools, "another client is listed the working parts").toEqual([
        "alpha.list_alpha",
        "beta.list_beta",
        "gamma.list_gamma",
      ]);
      const unmarkable = yield* listing(test, { kind: "internal", via: "listing" });
      expect(
        unmarkable.error,
        "an Executor that cannot mark a part unavailable is answered the failure, rather than a listing it would keep without that part's tools",
      ).toContain('The OpenAPI document under "down" could not be read');
    }),
);

const storedPart = Stored.make({
  namespace: "apps/openapi/alpha",
  source: { url: documentUrl("alpha") },
  allowedOrigin: origin,
  patches: [],
  freshFor: Duration.minutes(5),
  staleFor: Duration.days(1),
  listedName: (operation) => `alpha.${operation.operationId ?? operation.name}`,
  nameFor: (operationId, generated) => `alpha.${operationId ?? generated}`,
  sourceNames: () => [],
  readOnly: (method) => method === "GET",
});

const now = { startImmediately: true } as const;

it.effect(
  "a caller that stops waiting on a document another caller also waits on leaves the load running for the other, and the last to stop ends it",
  () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const fetched = { count: 0, stopped: 0 };
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          fetched.count++;
          yield* Deferred.succeed(asked, undefined);
          yield* Deferred.await(release).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                fetched.stopped++;
              }),
            ),
          );
          return HttpClientResponse.fromWeb(request, Response.json(documentOf("alpha")));
        }),
      );
      const part = yield* storedPart;
      const listed = part.listed.pipe(
        Effect.map((tools) => tools.map((tool) => tool.name)),
        Effect.provideService(HttpClient.HttpClient, http),
      );
      const first = yield* Effect.forkChild(listed, now);
      yield* Deferred.await(asked);
      const second = yield* Effect.forkChild(listed, now);
      yield* Fiber.interrupt(first);
      yield* Deferred.succeed(release, undefined);
      expect(
        yield* Fiber.join(second),
        "the second caller is answered, not failed by the first leaving",
      ).toEqual(["alpha.list_alpha"]);
      expect(fetched, "one download served both, and it was never stopped").toEqual({
        count: 1,
        stopped: 0,
      });
    }).pipe(Effect.provide(Layer.fresh(KeyValueStore.layerMemory))),
);

it.effect("when every caller waiting on a document has stopped, its download is stopped", () =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
    const http = HttpClient.make((request) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(asked, undefined);
        yield* Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)));
        return HttpClientResponse.fromWeb(request, Response.json(documentOf("alpha")));
      }),
    );
    const part = yield* storedPart;
    const listed = part.listed.pipe(Effect.provideService(HttpClient.HttpClient, http));
    const first = yield* Effect.forkChild(listed, now);
    yield* Deferred.await(asked);
    const second = yield* Effect.forkChild(listed, now);
    yield* Fiber.interrupt(first);
    yield* Fiber.interrupt(second);
    expect(Exit.isSuccess(yield* Effect.exit(Deferred.await(stopped)))).toBe(true);
  }).pipe(Effect.provide(Layer.fresh(KeyValueStore.layerMemory))),
);
