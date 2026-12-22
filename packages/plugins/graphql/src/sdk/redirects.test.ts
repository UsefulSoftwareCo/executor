import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import { FetchHttpClient, HttpServerResponse } from "effect/unstable/http";
import { introspectionFromSchema } from "graphql";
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

import { makeGreetingGraphqlSchema } from "../testing";
import { introspect } from "./introspect";
import { graphqlPlugin } from "./plugin";

const KEY = "dummy-api-key";
const introspectionJson = JSON.stringify({
  data: introspectionFromSchema(makeGreetingGraphqlSchema({ includeMutation: false })),
});

const serve = (status: number) =>
  Effect.gen(function* () {
    const received = yield* Ref.make(0);
    const other = yield* serveTestHttpApp(() =>
      Ref.update(received, (count) => count + 1).pipe(
        Effect.as(HttpServerResponse.jsonUnsafe({ data: { hello: "from the other origin" } })),
      ),
    );
    const api = yield* serveTestHttpApp(() =>
      Effect.succeed(
        HttpServerResponse.empty({ status, headers: { location: other.url("/graphql") } }),
      ),
    );
    return { api, other, received: Ref.get(received) };
  });

describe("GraphQL redirects", () => {
  for (const status of [302, 307]) {
    it.effect(`keeps an operation with its origin on a ${status}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const servers = yield* serve(status);
          const executor = yield* createExecutor(
            makeTestConfig({ plugins: [memoryCredentialsPlugin(), graphqlPlugin()] as const }),
          );
          yield* executor.graphql.addIntegration({
            endpoint: servers.api.url("/graphql"),
            slug: "redirecting",
            introspectionJson,
            authenticationTemplate: [
              { slug: "key", type: "apiKey", headers: { "X-API-Key": [variable("token")] } },
            ],
          });
          yield* executor.connections.create({
            owner: "org",
            name: ConnectionName.make("main"),
            integration: IntegrationSlug.make("redirecting"),
            template: AuthTemplateSlug.make("key"),
            value: KEY,
          });
          const result = yield* executor.execute(
            ToolAddress.make("tools.redirecting.org.main.query.hello"),
            {},
          );

          expect(yield* servers.received).toBe(0);
          expect(result).toMatchObject({
            ok: false,
            error: {
              code: "upstream_redirected",
              message: expect.stringContaining(servers.other.url("/graphql")),
            },
          });
        }),
      ),
    );
  }

  it.effect("keeps the credential with its origin during introspection", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* serve(307);
        const error = yield* introspect(servers.api.url("/graphql"), { "X-API-Key": KEY }).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.flip,
        );

        expect(yield* servers.received).toBe(0);
        expect(error).toMatchObject({
          message: expect.stringContaining(servers.other.url("/graphql")),
        });
      }),
    ),
  );
});
