import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Config, Effect, Option, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { MemberMcpUpstream } from "./member-mcp-upstream.ts";
import { driver } from "./platform.ts";

const Listening = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ port: Schema.Number }),
    Schema.Struct({ startFailure: Schema.String }),
  ]),
);

export type RemoteMcpAppVariant =
  | "two-prefixes"
  | "unprefixed"
  | "two-unprefixed"
  | "same-prefix"
  | "shared-account"
  | "two-credentials"
  | "query-key"
  | "open-static"
  | "open-default"
  | "with-options"
  | "split";

export interface ListedTool {
  readonly name: string;
  readonly inputSchema?: unknown;
  readonly _meta?: Readonly<Record<string, unknown>> | undefined;
  readonly description?: string | undefined;
  readonly annotations?:
    | {
        readonly readOnlyHint?: boolean | undefined;
        readonly destructiveHint?: boolean | undefined;
      }
    | undefined;
}

const launch = (
  upstream: MemberMcpUpstream,
  tokens: Readonly<Record<string, string>>,
  variant: RemoteMcpAppVariant = "two-prefixes",
  openKey = "",
  secondUrl = "",
) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serve = yield* Config.String("REMOTE_MCP_APP_SERVE").pipe(
      Config.withDefault("packages/apps-next/testing/remote-mcp/serve.ts"),
      Effect.orDie,
    );
    const child = yield* processes.spawn(
      ChildProcess.make("bun", [serve], {
        env: {
          REMOTE_MCP_UPSTREAM: upstream.url,
          REMOTE_MCP_TOKENS: JSON.stringify(tokens),
          REMOTE_MCP_APP: variant,
          REMOTE_MCP_OPEN_KEY: openKey,
          REMOTE_MCP_SECOND: secondUrl,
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
      return yield* Effect.die(
        new Error(`The RemoteMcp test app did not start: ${errors.join("")}`),
      );
    const listening = yield* Schema.decodeUnknownEffect(Listening)(first.value).pipe(Effect.orDie);
    if ("startFailure" in listening)
      return { started: false as const, startFailure: listening.startFailure };
    const { port } = listening;
    const url = `http://127.0.0.1:${port}/mcp`;
    const connect = (
      member: string | undefined,
      host = false,
      ui = false,
      readsUnavailableParts = true,
    ) =>
      Effect.gen(function* () {
        const client = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new Client(
                { name: "remote-mcp-app-check", version: "1" },
                {
                  versionNegotiation: { mode: { pin: "2026-07-28" } },
                  ...(ui
                    ? {
                        capabilities: {
                          extensions: {
                            "io.modelcontextprotocol/ui": {
                              mimeTypes: ["text/html;profile=mcp-app"],
                            },
                          },
                        },
                      }
                    : {}),
                },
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
                            ...(readsUnavailableParts ? { readsUnavailableParts } : {}),
                          }),
                        }
                      : {}),
                  },
                },
        });
        yield* driver("connect to the RemoteMcp test app", () => client.connect(transport));
        const use = <A>(operation: string, action: (mcp: Client) => Promise<A>) =>
          driver(operation, () => action(client));
        return {
          use,
          revision: client.getNegotiatedProtocolVersion(),
          serverInfo: client.getServerVersion(),
          instructions: client.getInstructions(),
          list: use("list the app's tools", (mcp) => mcp.listTools()).pipe(
            Effect.map((listed): ReadonlyArray<ListedTool> => listed.tools),
          ),
          call: (name: string, args: Record<string, unknown> = {}) =>
            use(`call ${name}`, (mcp) => mcp.callTool({ name, arguments: args })),
        };
      });
    return {
      started: true as const,
      rpc: (
        member: string,
        method: string,
        contentType: string,
        body: string,
        name?: string,
        headers: Readonly<Record<string, string>> = {},
      ) =>
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeaders({
                "x-test-member": member,
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": method,
                ...(name === undefined ? {} : { "mcp-name": name }),
                ...headers,
              }),
              HttpClientRequest.bodyText(body, contentType),
            ),
          );
          return { status: response.status, text: yield* response.text };
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.orDie),
      url,
      as: (member: string) => connect(member),
      withoutCaller: connect(undefined),
      asHost: (member: string) => connect(member, true),
      asHostWithoutMarkers: (member: string) => connect(member, true, false, false),
      asUi: (member: string) => connect(member, false, true),
      errors,
      logged: Effect.sync(() => errors.join("")),
    };
  });

export const remoteMcpApp = (
  upstream: MemberMcpUpstream,
  tokens: Readonly<Record<string, string>>,
  variant: RemoteMcpAppVariant = "two-prefixes",
  openKey = "",
  secondUrl = "",
) =>
  Effect.flatMap(launch(upstream, tokens, variant, openKey, secondUrl), (launched) =>
    launched.started
      ? Effect.succeed(launched)
      : Effect.die(new Error(`The RemoteMcp test app did not start: ${launched.startFailure}`)),
  );

export const remoteMcpAppStartFailure = (
  upstream: MemberMcpUpstream,
  tokens: Readonly<Record<string, string>>,
  variant: RemoteMcpAppVariant,
) =>
  Effect.map(launch(upstream, tokens, variant), (launched) =>
    launched.started ? null : launched.startFailure,
  );
