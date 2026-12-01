import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Config, Effect, Option, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { driver } from "./platform.ts";

const Listening = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ port: Schema.Number }),
    Schema.Struct({ startFailure: Schema.String }),
  ]),
);

export interface ListedTool {
  readonly name: string;
  readonly description?: string | undefined;
  readonly annotations?:
    | {
        readonly readOnlyHint?: boolean | undefined;
        readonly destructiveHint?: boolean | undefined;
      }
    | undefined;
}

export type OpenApiHttp = "member" | "static";

const launch = (
  api: string,
  tokens: Readonly<Record<string, string>>,
  http: OpenApiHttp,
  key: string,
  declared: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serve = yield* Config.String("OPENAPI_APP_SERVE").pipe(
      Config.withDefault("packages/apps-next/testing/openapi/serve.ts"),
      Effect.orDie,
    );
    const child = yield* processes.spawn(
      ChildProcess.make("bun", [serve], {
        env: {
          OPENAPI_API: api,
          OPENAPI_TOKENS: JSON.stringify(tokens),
          OPENAPI_HTTP: http,
          OPENAPI_SHOP_KEY: key,
          OPENAPI_DECLARED: declared.join(","),
        },
        extendEnv: true,
      }),
    );
    const errors: Array<string> = [];
    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) => Effect.sync(() => errors.push(text))),
      Effect.forkScoped,
    );
    const first = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.startsWith('{"port"') || line.startsWith('{"startFailure"')),
      Stream.runHead,
      Effect.orDie,
    );
    if (Option.isNone(first))
      return yield* Effect.die(new Error(`The OpenApi test app did not start: ${errors.join("")}`));
    const listening = yield* Schema.decodeUnknownEffect(Listening)(first.value).pipe(Effect.orDie);
    if ("startFailure" in listening)
      return { started: false as const, startFailure: listening.startFailure };
    const { port } = listening;
    const url = `http://127.0.0.1:${port}/mcp`;
    const connect = (member: string | undefined) =>
      Effect.gen(function* () {
        const client = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new Client(
                { name: "openapi-app-check", version: "1" },
                { versionNegotiation: { mode: { pin: "2026-07-28" } } },
              ),
          ),
          (opened) => driver("close the app's MCP client", () => opened.close()).pipe(Effect.orDie),
        );
        const transport = new StreamableHTTPClientTransport(new URL(url), {
          requestInit: member === undefined ? {} : { headers: { "x-test-member": member } },
        });
        yield* driver("connect to the OpenApi test app", () => client.connect(transport));
        const use = <A>(operation: string, action: (mcp: Client) => Promise<A>) =>
          driver(operation, () => action(client));
        return {
          use,
          revision: client.getNegotiatedProtocolVersion(),
          list: use("list the app's tools", (mcp) => mcp.listTools()).pipe(
            Effect.map((listed): ReadonlyArray<ListedTool> => listed.tools),
          ),
          call: (name: string, args: Record<string, unknown> = {}) =>
            use(`call ${name}`, (mcp) => mcp.callTool({ name, arguments: args })),
        };
      });
    return {
      started: true as const,
      url,
      as: (member: string) => connect(member),
      withoutCaller: connect(undefined),
      errors,
      logged: Effect.sync(() => errors.join("")),
    };
  });

export const openApiApp = (
  api: string,
  tokens: Readonly<Record<string, string>>,
  http: OpenApiHttp = "member",
  key = "",
  declared: ReadonlyArray<string> = [],
) =>
  Effect.flatMap(launch(api, tokens, http, key, declared), (launched) =>
    launched.started
      ? Effect.succeed(launched)
      : Effect.die(new Error(`The OpenApi test app did not start: ${launched.startFailure}`)),
  );
