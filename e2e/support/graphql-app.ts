import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { driver } from "./platform.ts";

const Listening = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ port: Schema.Number }),
    Schema.Struct({ startFailure: Schema.String }),
  ]),
);

const GraphqlReceived = Schema.Struct({
  path: Schema.String,
  member: Schema.String,
  authorization: Schema.NullOr(Schema.String),
  status: Schema.Number,
  introspection: Schema.Boolean,
  query: Schema.String,
  variables: Schema.Unknown,
});
export type GraphqlReceived = typeof GraphqlReceived.Type;

export interface ListedTool {
  readonly name: string;
  readonly _meta?: Readonly<Record<string, unknown>> | undefined;
  readonly description?: string | undefined;
  readonly inputSchema: { readonly properties?: Readonly<Record<string, unknown>> | undefined };
  readonly annotations?:
    | {
        readonly readOnlyHint?: boolean | undefined;
        readonly destructiveHint?: boolean | undefined;
      }
    | undefined;
}

const started = (script: string, env: Readonly<Record<string, string>>, what: string) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* processes.spawn(
      ChildProcess.make("bun", [script], { env, extendEnv: true }),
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
      return yield* Effect.die(new Error(`${what} did not start: ${errors.join("")}`));
    const listening = yield* Schema.decodeUnknownEffect(Listening)(first.value).pipe(Effect.orDie);
    if ("startFailure" in listening)
      return yield* Effect.die(new Error(`${what} did not start: ${listening.startFailure}`));
    return { port: listening.port, logged: Effect.sync(() => errors.join("")) };
  });

export const graphqlUpstream = (options?: { readonly extraFields?: number }) =>
  Effect.gen(function* () {
    const { port } = yield* started(
      "packages/apps-next/testing/graphql/upstream.ts",
      { GRAPHQL_EXTRA_FIELDS: String(options?.extraFields ?? 0) },
      "The GraphQL stand-in",
    );
    const origin = `http://127.0.0.1:${port}`;
    const http = yield* HttpClient.HttpClient;
    const control = (change: Readonly<Record<string, unknown>>) =>
      http
        .execute(
          HttpClientRequest.post(`${origin}/control`).pipe(
            HttpClientRequest.bodyJsonUnsafe(change),
          ),
        )
        .pipe(
          Effect.flatMap((response) => response.text),
          Effect.orDie,
          Effect.asVoid,
        );
    return {
      origin,
      url: `${origin}/graphql`,
      many: "token-many",
      few: "token-few",
      received: http.get(`${origin}/control`).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(GraphqlReceived))),
        Effect.orDie,
      ),
      forget: control({ forget: true }),
      redirectTo: (target: string | null, only?: "many" | "few" | "open") =>
        control({ redirect: target, redirectOnly: only ?? null }),
      hostileIntrospection: (
        kind: "deep" | "wide" | "huge" | null,
        only?: "many" | "few" | "open",
      ) => control({ hostileIntrospection: kind, introspectionErrorOnly: only ?? null }),
      refuseIntrospection: (message: string | null, only?: "many" | "few" | "open") =>
        control({ introspectionError: message, introspectionErrorOnly: only ?? null }),
      failWith: (status: number | null, only?: "many" | "few" | "open") =>
        control({ failWith: status, failOnly: only ?? null }),
      answerErrors: (on: boolean | string) => control({ errors: on }),
      hang: (on: boolean) => control({ hang: on }),
      stallBody: (on: boolean) => control({ stallBody: on }),
    };
  });

export type GraphqlUpstream = Effect.Success<ReturnType<typeof graphqlUpstream>>;

export const graphqlApp = (upstream: GraphqlUpstream, tokens: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const app = yield* started(
      "packages/apps-next/testing/graphql/serve.ts",
      { GRAPHQL_UPSTREAM: upstream.url, GRAPHQL_TOKENS: JSON.stringify(tokens) },
      "The GraphQL test app",
    );
    const url = `http://127.0.0.1:${app.port}/mcp`;
    const http = yield* HttpClient.HttpClient;
    const advance = (ms: number) =>
      http.post(`http://127.0.0.1:${app.port}/test/advance/${ms}`).pipe(
        Effect.flatMap((response) => response.text),
        Effect.orDie,
        Effect.asVoid,
      );
    const connect = (member: string | undefined, host = false) =>
      Effect.gen(function* () {
        const client = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new Client(
                { name: "graphql-app-check", version: "1" },
                { versionNegotiation: { mode: { pin: "2026-07-28" } } },
              ),
          ),
          (opened) => driver("close the app's MCP client", () => opened.close()).pipe(Effect.orDie),
        );
        const transport = new StreamableHTTPClientTransport(new URL(url), {
          requestInit:
            member === undefined
              ? {}
              : {
                  headers: {
                    "x-test-member": member,
                    ...(host
                      ? {
                          "x-executor-call": JSON.stringify({
                            invocation: "inv_listing",
                            via: "internal",
                            reference: null,
                            kind: "internal",
                            name: "tools/list",
                            readsUnavailableParts: true,
                          }),
                        }
                      : {}),
                  },
                },
        });
        yield* driver("connect to the GraphQL test app", () => client.connect(transport));
        const use = <A>(operation: string, action: (mcp: Client) => Promise<A>) =>
          driver(operation, () => action(client));
        return {
          instructions: client.getInstructions(),
          list: use("list the app's tools", (mcp) => mcp.listTools()).pipe(
            Effect.map(
              (listed): ReadonlyArray<ListedTool> => listed.tools as ReadonlyArray<ListedTool>,
            ),
          ),
          listed: use("list the app's tools", (mcp) => mcp.listTools()).pipe(Effect.result),
          call: (name: string, args: Record<string, unknown> = {}) =>
            use(`call ${name}`, (mcp) => mcp.callTool({ name, arguments: args })),
          tried: (name: string, args: Record<string, unknown> = {}) =>
            use(`call ${name}`, (mcp) => mcp.callTool({ name, arguments: args })).pipe(
              Effect.result,
            ),
        };
      });
    const approvalOf = (
      member: string,
      name: string,
      args: Readonly<Record<string, unknown>> = { arguments: { title: "x" } },
    ) =>
      http
        .execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeaders({
              "x-test-member": member,
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "executor/approval",
            }),
            HttpClientRequest.bodyText(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "executor/approval",
                params: {
                  name,
                  arguments: args,
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                  },
                },
              }),
              "application/json",
            ),
          ),
        )
        .pipe(
          Effect.flatMap((response) => response.text),
          Effect.map((text) => {
            const parsed = JSON.parse(text) as {
              readonly result?: { readonly approval?: unknown };
            };
            return parsed.result !== undefined && "approval" in parsed.result
              ? parsed.result.approval
              : "missing";
          }),
          Effect.orDie,
        );
    return {
      url,
      approvalOf,
      as: (member: string) => connect(member),
      asHost: (member: string) => connect(member, true),
      withoutCaller: connect(undefined),
      logged: app.logged,
      advance,
    };
  });
