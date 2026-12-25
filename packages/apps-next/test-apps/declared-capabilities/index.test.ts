import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { proxied, rpc } from "../remote-parity/proxy.ts";

const server = McpServer.layerHttpRequestScoped({
  name: "declared-capabilities",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const emptyPrompts = McpServer.promptCatalog({
  list: Effect.succeed([]),
  get: () => Effect.succeed(undefined),
  complete: () => Effect.succeed(undefined),
});

const emptyResources = McpServer.resourceCatalog({
  list: Effect.succeed([]),
  templates: Effect.succeed([]),
  read: () => Effect.succeed(undefined),
});

/** What the server declares: Executor never asks an app for a list it leaves out here. */
const declared = (test: Testing.TestApp) =>
  Effect.map(rpc(test, "server/discover"), ({ result }) => {
    const { prompts, resources } = (result?.["capabilities"] ?? {}) as Record<string, unknown>;
    return { prompts: prompts !== undefined, resources: resources !== undefined };
  });

it.effect("server/discover declares prompts for a prompt catalog that lists none", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(emptyPrompts.pipe(Layer.provide(server)));
    expect(yield* declared(test)).toEqual({ prompts: true, resources: false });
  }).pipe(Effect.scoped),
);

it.effect("server/discover declares resources for a resource catalog that lists none", () =>
  Effect.gen(function* () {
    const test = yield* Testing.make(emptyResources.pipe(Layer.provide(server)));
    expect(yield* declared(test)).toEqual({ prompts: false, resources: true });
  }).pipe(Effect.scoped),
);

it.effect("server/discover declares both for a remote proxy whose remote server is down", () =>
  Effect.gen(function* () {
    const down = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response("Down for maintenance", { status: 503 })),
      ),
    );
    const test = yield* Testing.make(proxied(), { http: down, print: "none" });
    expect((yield* rpc(test, "prompts/list")).error).toBeDefined();
    expect(yield* declared(test)).toEqual({ prompts: true, resources: true });
  }).pipe(Effect.scoped),
);
