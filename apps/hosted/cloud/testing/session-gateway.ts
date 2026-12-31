import { registerHooks } from "node:module";
import { McpAccess, McpAuthentication, singleResourceOrigin } from "@executor-js/hosted-server";
import { NamedOrganizationsList } from "@executor-js/sdk/core";
import { RandomProvider, Stack } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { Api } from "../src/infrastructure/api-worker.ts";
import { cloudMcp, twinSessionsBinding } from "../src/infrastructure/mcp.ts";

// external: Only workerd has this module. The gateway takes waitUntil from it.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "cloudflare:workers"
      ? { url: "data:text/javascript,export const waitUntil = () => {};", shortCircuit: true }
      : next(specifier, context),
});

const origin = "https://example.test";
const twinOrganization = "twin";

const listTools = (organization: string) =>
  HttpServerRequest.fromWeb(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${organization}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );

const memberOf = (organization: string) =>
  McpAuthentication.of({
    origin,
    issuer: origin,
    resourceOrigins: singleResourceOrigin(origin),
    authenticate: () =>
      Schema.decodeUnknownEffect(McpAccess)({
        userId: "user",
        clientId: "client",
        access: { organization, owner: "owner", role: "member" },
        grant: { id: "grant", policy: { kind: "all" }, target: { kind: "mcp", mode: "model" } },
      }).pipe(Effect.orDie),
    browserGrant: () => Effect.die("unexpected browser grant"),
    describe: () => Effect.die("unexpected describe"),
  });

export const sessionsAskedFor = (settings: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const asked: Array<{ readonly binding: string; readonly options: unknown }> = [];
    const namespace = (binding: string) => {
      const get = (_session: string, options?: unknown) => {
        asked.push({ binding, options });
        return { fetch: async () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }) };
      };
      return { get, getByName: get, idFromName: String, idFromString: String };
    };
    const gateway = Effect.gen(function* () {
      const mcp = yield* cloudMcp;
      for (const organization of ["front", twinOrganization])
        yield* mcp.http.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, listTools(organization)),
          Effect.provideService(McpAuthentication, memberOf(organization)),
          Effect.orDie,
        );
      return { mcpBrowserGrant: () => Effect.die("unexpected grant request") };
    }).pipe(
      Effect.provideService(NamedOrganizationsList, { kind: "named", ids: [twinOrganization] }),
      Effect.provideService(Cloudflare.WorkerEnvironment, {
        ...settings,
        COLO_LOOKUP: false,
        McpSession: namespace("McpSession"),
        [twinSessionsBinding]: namespace(twinSessionsBinding),
      }),
      Effect.provide(
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ALCHEMY_PHASE: "runtime" } })),
      ),
    );
    yield* Layer.build(Api.make({ main: "virtual" }, gateway)).pipe(
      Effect.provide(RandomProvider()),
      Effect.provideService(Stack, {
        name: "test",
        stage: "test",
        resources: {},
        bindings: {},
        actions: {},
      }),
      Effect.provideService(Cloudflare.Providers, {
        kind: "ProviderCollection",
        providers: {},
        get: () => undefined,
      }),
      Effect.scoped,
    );
    return asked;
  });
