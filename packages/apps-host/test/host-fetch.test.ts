import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpRouter } from "effect/http";
import type { SqlClient } from "effect/sql";
import { makeControlPlane } from "../src/node/control-plane.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import declarations from "./host-fetch.verifies.ts";

const Greet = Tool.make("greet", {
  description: "Greets the caller",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
});

const Greeter = Toolkit.make(Greet);

const appMcp = McpServer.toolkit(Greeter).pipe(
  Layer.provide(Greeter.toLayer({ greet: ({ name }) => Effect.succeed(`hello ${name}`) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "greeter",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const answering = (
  who: string,
  seen: Array<string>,
  answer: (request: Request) => Promise<Response>,
) =>
  ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push(`${who} ${request.method} ${request.url}`);
    return answer(request);
  }) as typeof globalThis.fetch;

const refusing = async (_request: Request) =>
  new Response("the surrounding runtime's fetch answered", { status: 530 });

const hostWith = (send: typeof globalThis.fetch) =>
  ({
    fetchFor: () => send,
    records: () => Effect.succeed({ ok: true, value: undefined }),
  }) as unknown as AppsHost;

const surroundings = Schema.Literals(["a client built with its fetch", "its fetch"]);

const controlPlaneIn = (surrounding: typeof surroundings.Type) =>
  Effect.gen(function* () {
    const app = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(appMcp, { disableLogger: true })),
      (served) => Effect.promise(() => served.dispose()),
    );
    const seen: Array<string> = [];
    const plane = yield* makeControlPlane({
      host: Effect.succeed(hostWith(answering("host", seen, (request) => app.handler(request)))),
      sql: {} as SqlClient.SqlClient,
      toolSearch: {} as Parameters<typeof makeControlPlane>[0]["toolSearch"],
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
    }).pipe(Effect.provide(Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto)));
    const global = answering("global", seen, refusing);
    const surroundedBy = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      surrounding === "its fetch"
        ? effect.pipe(Effect.provideService(FetchHttpClient.Fetch, global))
        : effect.pipe(
            Effect.provide(
              FetchHttpClient.layer.pipe(
                Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, global)),
              ),
            ),
          );
    return { plane, seen, surroundedBy };
  });

const onlyTheHostAnswered = (seen: ReadonlyArray<string>, path: string) => {
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((line) => !line.startsWith("host "))).toEqual([]);
  expect(seen.every((line) => line.endsWith(`http://app.internal${path}`))).toBe(true);
};

tests(declarations, {
  "listings-go-through-the-host": property(
    { path: Schema.Literals(["/mcp", "/mcp?member=1"]), surrounding: surroundings },
    ({ path, surrounding }) =>
      Effect.gen(function* () {
        const { plane, seen, surroundedBy } = yield* controlPlaneIn(surrounding);
        const listed = yield* Effect.exit(
          surroundedBy(plane.mcp("app", path, undefined, (client) => client.listTools())),
        );
        onlyTheHostAnswered(seen, path);
        expect(Exit.map(listed, (tools) => tools.map((tool) => tool.name))).toEqual(
          Exit.succeed(["greet"]),
        );
      }).pipe(Effect.scoped),
  ),
  "calls-go-through-the-host": property(
    {
      path: Schema.Literals(["/mcp", "/mcp?member=1"]),
      name: Schema.Literals(["Ada", "Grace"]),
      surrounding: surroundings,
    },
    ({ path, name, surrounding }) =>
      Effect.gen(function* () {
        const { plane, seen, surroundedBy } = yield* controlPlaneIn(surrounding);
        const answer = yield* Effect.exit(
          surroundedBy(
            plane.callTool("app", path, undefined, {
              name: "greet",
              inputSchema: { type: "object", properties: { name: { type: "string" } } },
              arguments: { name },
            }),
          ),
        );
        onlyTheHostAnswered(seen, path);
        expect(Exit.map(answer, (called) => called.content)).toEqual(
          Exit.succeed([{ type: "text", text: `hello ${name}` }]),
        );
      }).pipe(Effect.scoped),
  ),
});
