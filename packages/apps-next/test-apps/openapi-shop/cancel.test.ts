import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.slow.example.test";
const documentUrl = "https://docs.slow.example.test/openapi.json";

const document = {
  openapi: "3.1.0",
  info: { title: "Slow", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/report": {
      get: {
        operationId: "Report",
        responses: {
          "200": { description: "ok", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "slow",
  description: "An API whose answer never finishes.",
  source: { url: documentUrl },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "slow-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "when the caller stops a call whose answer is still arriving, the upstream body is cancelled",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const cancelled = yield* Deferred.make<void>();
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.url === documentUrl)
            return HttpClientResponse.fromWeb(request, Response.json(document));
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
              controller.enqueue(new TextEncoder().encode("the first part of a long report"));
              Deferred.doneUnsafe(started, Effect.void);
            },
            cancel: () => {
              Deferred.doneUnsafe(cancelled, Effect.void);
            },
          });
          return HttpClientResponse.fromWeb(
            request,
            new Response(body, { headers: { "content-type": "text/plain" } }),
          );
        }),
      );
      const viewer = yield* Testing.make(app, { http, print: "none" });
      const call = yield* Effect.forkChild(viewer.callTool("slow.Report", {}, { as: "ada" }));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(call);
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            const settled = setTimeout(resolve, 2000);
            void Effect.runPromise(Deferred.await(cancelled)).then(() => {
              clearTimeout(settled);
              resolve();
            });
          }),
      );
      expect(
        yield* Deferred.isDone(cancelled),
        "the upstream reader was cancelled when the call stopped",
      ).toBe(true);
    }).pipe(Effect.scoped),
);
