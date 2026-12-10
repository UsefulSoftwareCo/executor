import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpRouter } from "effect/http";
import type { SqlClient } from "effect/sql";
import { PlatformStopped, platformStops } from "../src/contracts/host-api.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import type { ActiveDeployment, McpTool } from "../src/node/storage.ts";
import declarations from "./budget-stop-not-resent.verifies.ts";

const Look = Tool.make("look", {
  description: "Reads something",
  parameters: Schema.Struct({ what: Schema.String }),
  success: Schema.String,
});

const Tools = Toolkit.make(Look);

const appMcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ look: ({ what }) => Effect.succeed(`saw ${what}`) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "looker",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const methodOf = async (request: Request) => {
  const text = await request.clone().text();
  if (text === "") return undefined;
  const parsed = JSON.parse(text) as { readonly method?: unknown };
  return typeof parsed.method === "string" ? parsed.method : undefined;
};

const cutAfterHeaders = (answer: (request: Request) => Promise<Response>, calls: Array<string>) =>
  ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    return methodOf(request).then(async (method) => {
      const response = await answer(request);
      if (method !== "tools/call") return response;
      calls.push(method);
      return new Response(
        new ReadableStream<Uint8Array>({
          pull: (controller) =>
            controller.error(new PlatformStopped(platformStops.subrequestBudget())),
        }),
        { status: response.status, headers: response.headers },
      );
    });
  }) as typeof globalThis.fetch;

const deployment: ActiveDeployment = {
  app: "app_looker",
  id: "dpl_looker",
  owner: "organization:local",
  build: "bld_looker",
  source_commit: null,
  instructions: null,
  unavailable: null,
  skills: [],
  mcp_path: "/mcp",
  public_paths: [],
  tools_ttl_ms: null,
  listed_at: null,
  refreshed_at: null,
  needs_setup: null,
  created_at: new Date(0),
  description: null,
  per_member: false,
  deploying: false,
};

const tool: McpTool = {
  name: "look",
  description: "Reads something",
  inputSchema: { type: "object", properties: { what: { type: "string" } } },
  readOnly: true,
};

const identity = { user: { id: "u1" }, organization: { id: "local" } };

tests(declarations, {
  "budget-stop-after-headers-is-not-resent": property(
    { what: Schema.Literals(["mail", "notes"]) },
    ({ what }) =>
      Effect.gen(function* () {
        const app = yield* Effect.acquireRelease(
          Effect.sync(() => HttpRouter.toWebHandler(appMcp, { disableLogger: true })),
          (served) => Effect.promise(() => served.dispose()),
        );
        const calls: Array<string> = [];
        const host = {
          fetchFor: () => cutAfterHeaders((request) => app.handler(request), calls),
          records: () => Effect.succeed({ ok: true, value: true }),
        } as unknown as AppsHost;
        const real = yield* makeControlPlane({
          host: Effect.succeed(host),
          sql: {} as SqlClient.SqlClient,
          toolSearch: {} as Parameters<typeof makeControlPlane>[0]["toolSearch"],
          appUrl: () => Effect.succeed("https://app.example"),
          identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
        }).pipe(Effect.provide(Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto)));
        const plane = {
          ...real,
          host: Effect.succeed(host),
          active: () => Effect.succeed(deployment),
          tool: () => Effect.succeed(tool),
          freshenLater: () => Effect.void,
        };
        let hosted: { readonly callTool: (input: never) => Effect.Effect<unknown, unknown> } = {
          callTool: () => Effect.die(new Error("the gateway built no backend")),
        };
        appsHostBackend({ [AppsHostPlane]: plane } as never, {} as never, {
          restrict: (backend) => {
            hosted = backend as unknown as typeof hosted;
            return backend;
          },
          caller: Effect.succeed(identity as never),
        });
        const answered = yield* Effect.exit(
          hosted.callTool({ app: deployment.app, tool: "look", input: { what } } as never),
        );
        expect(calls).toEqual(["tools/call"]);
        const failure = Exit.isFailure(answered)
          ? (answered.cause.reasons[0] as { readonly error?: unknown } | undefined)?.error
          : undefined;
        expect(failure, String(answered)).toMatchObject({
          stopped: { tag: "SubrequestBudget", retryable: true },
        });
        expect(failure).not.toHaveProperty("mayHaveWritten");
      }).pipe(Effect.scoped),
  ),
});
