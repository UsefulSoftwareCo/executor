import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Ref } from "effect";
import { FetchHttpClient, HttpServerResponse } from "effect/unstable/http";
import {
  AuthTemplateSlug,
  ConnectionName,
  createExecutor,
  IntegrationSlug,
  ToolAddress,
} from "@executor-js/sdk";
import { variable } from "@executor-js/sdk/http-auth";
import {
  makeTestConfig,
  memoryCredentialsPlugin,
  serveTestHttpApp,
} from "@executor-js/sdk/testing";

import { fetchSpecText } from "./parse";
import { invokeWithLayer } from "./invoke";
import { openApiPlugin } from "./plugin";
import { OperationBinding } from "./types";

const KEY = "dummy-api-key";
const SHORT_KEY = "zq7";

/** An API that answers `/moved*` with a redirect to another origin, and that
 *  origin, which records its requests. */
const serve = (status: number, target: (search: string) => string) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<string>>([]);
    const other = yield* serveTestHttpApp((request) =>
      Effect.gen(function* () {
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        yield* Ref.update(received, (all) => [
          ...all,
          JSON.stringify({ url: request.url, headers: request.headers, body }),
        ]);
        return HttpServerResponse.jsonUnsafe({ from: "other" });
      }),
    );
    const api = yield* serveTestHttpApp((request) =>
      Effect.succeed(
        HttpServerResponse.empty({
          status,
          headers: { location: other.url(target(new URL(request.url, "http://api").search)) },
        }),
      ),
    );
    return { api, other, received: Ref.get(received) };
  });

const operation = (method: "get" | "post") =>
  OperationBinding.make({
    method,
    servers: [],
    pathTemplate: "/moved",
    parameters: [],
    requestBody: Option.none(),
    responseBody: Option.none(),
  });

const spec = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Redirecting", version: "1" },
  paths: {
    "/moved": { get: { operationId: "getMoved", responses: { "200": { description: "ok" } } } },
  },
});

describe("OpenAPI redirects", () => {
  it.effect("keeps the credential with its origin on a download", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* serve(302, () => "/file");
        const result = yield* invokeWithLayer(
          operation("get"),
          {},
          servers.api.url(""),
          { "X-API-Key": KEY },
          { key: KEY },
          FetchHttpClient.layer,
        );

        expect(result.status).toBe(200);
        const received = yield* servers.received;
        expect(received).toHaveLength(1);
        expect(received[0]).not.toContain(KEY);
      }),
    ),
  );

  it.effect("keeps a write with its origin", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* serve(307, () => "/moved");
        const error = yield* invokeWithLayer(
          operation("post"),
          {},
          servers.api.url(""),
          { "X-API-Key": KEY },
          {},
          FetchHttpClient.layer,
        ).pipe(Effect.flip);

        expect(yield* servers.received).toEqual([]);
        expect(error).toMatchObject({
          message: expect.stringContaining(servers.other.url("/moved")),
        });
      }),
    ),
  );

  for (const [name, target] of [
    ["query", (search: string) => `/moved${search}`],
    ["path", (search: string) => `/moved/${new URLSearchParams(search).get("api_key")}`],
  ] as const)
    it.effect(`keeps a short key with its origin in an address's ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const servers = yield* serve(302, target);
          const executor = yield* createExecutor(
            makeTestConfig({ plugins: [memoryCredentialsPlugin(), openApiPlugin()] as const }),
          );
          yield* executor.openapi.addSpec({
            spec: { kind: "blob", value: spec },
            slug: "redirecting",
            baseUrl: servers.api.url(""),
            authenticationTemplate: [
              { slug: "key", type: "apiKey", queryParams: { api_key: [variable("token")] } },
            ],
          });
          yield* executor.connections.create({
            owner: "org",
            name: ConnectionName.make("main"),
            integration: IntegrationSlug.make("redirecting"),
            template: AuthTemplateSlug.make("key"),
            value: SHORT_KEY,
          });
          const tools = yield* executor.tools.list();
          const tool = tools.find((candidate) => String(candidate.address).includes("redirecting"));
          const result = yield* executor.execute(ToolAddress.make(String(tool?.address)), {});

          expect(yield* servers.received).toEqual([]);
          expect(result).toMatchObject({
            ok: false,
            error: {
              code: "upstream_redirected",
              message: expect.stringContaining(new URL(servers.other.url("/")).origin),
            },
          });
          expect(JSON.stringify(result)).not.toContain(SHORT_KEY);
        }),
      ),
    );

  it.effect("follows an address that holds a setting that is not a credential", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* serve(302, (search) => `/moved${search}`);
        const result = yield* invokeWithLayer(
          operation("get"),
          {},
          servers.api.url(""),
          { "X-API-Key": KEY },
          { "api-version": "1" },
          FetchHttpClient.layer,
        );

        expect(result.status).toBe(200);
        expect((yield* servers.received).join()).not.toContain(KEY);
      }),
    ),
  );

  it.effect("keeps a spec's credentials with its origin when the spec has moved", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* serve(302, () => "/openapi.json");
        const text = yield* fetchSpecText(servers.api.url("/openapi.json"), {
          headers: { "X-API-Key": KEY },
        }).pipe(Effect.provide(FetchHttpClient.layer));

        expect(text).toContain("other");
        expect((yield* servers.received).join()).not.toContain(KEY);
      }),
    ),
  );
});
