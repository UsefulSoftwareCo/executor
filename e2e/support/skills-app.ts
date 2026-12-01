import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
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

const Control = Schema.Struct({
  head: Schema.String,
  received: Schema.Array(
    Schema.Struct({ path: Schema.String, authorization: Schema.NullOr(Schema.String) }),
  ),
});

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

export const githubStandIn = (options?: {
  readonly token?: string;
  readonly tokens?: Readonly<Record<string, string>>;
}) =>
  Effect.gen(function* () {
    const { port } = yield* started(
      "packages/apps-next/testing/skills/github.ts",
      {
        SKILLS_GITHUB_TOKEN: options?.token ?? "",
        SKILLS_GITHUB_TOKENS: JSON.stringify(options?.tokens ?? {}),
      },
      "The GitHub stand-in",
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
    const state = http.get(`${origin}/control`).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Control)),
      Effect.orDie,
    );
    return {
      origin,
      received: Effect.map(state, (read) => read.received),
      forget: control({ forget: true }),
      failWith: (status: number | null) => control({ failWith: status }),
      commit: (files: Readonly<Record<string, string>>) => control({ files }),
    };
  });

export type GithubStandIn = Effect.Success<ReturnType<typeof githubStandIn>>;

const WellKnownControl = Schema.Struct({ received: Schema.Array(Schema.String) });

export const wellKnownStandIn = Effect.gen(function* () {
  const { port } = yield* started(
    "packages/apps-next/testing/skills/well-known.ts",
    {},
    "The well-known skills stand-in",
  );
  const origin = `http://127.0.0.1:${port}`;
  const http = yield* HttpClient.HttpClient;
  const control = (change: Readonly<Record<string, unknown>>) =>
    http
      .execute(
        HttpClientRequest.post(`${origin}/control`).pipe(HttpClientRequest.bodyJsonUnsafe(change)),
      )
      .pipe(
        Effect.flatMap((response) => response.text),
        Effect.orDie,
        Effect.asVoid,
      );
  const received = http.get(`${origin}/control`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(WellKnownControl)),
    Effect.map((read) => read.received),
    Effect.orDie,
  );
  return {
    origin,
    received,
    forget: control({ forget: true }),
    versioned: (on: boolean) => control({ versioned: on }),
    changeDuringRead: (on: boolean) => control({ changeDuringRead: on }),
    escaping: (on: boolean) => control({ escaping: on }),
    publishTriage: (text: string, version?: number) =>
      control(version === undefined ? { triage: text } : { triage: text, version }),
    publishTriageAfterNextIndex: (text: string) => control({ switchTriageAfterIndex: text }),
  };
});

export const skillsApp = (
  github: { readonly origin: string },
  variant: "public" | "with-tools" | "private" | "with-recorded" | "well-known",
  tokens: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const app = yield* started(
      "packages/apps-next/testing/skills/serve.ts",
      { SKILLS_GITHUB: github.origin, SKILLS_TOKENS: JSON.stringify(tokens), SKILLS_APP: variant },
      "The skills test app",
    );
    const url = `http://127.0.0.1:${app.port}/mcp`;
    const connect = (member: string) =>
      Effect.gen(function* () {
        const client = yield* Effect.acquireRelease(
          Effect.sync(
            () =>
              new Client(
                { name: "skills-app-check", version: "1" },
                { versionNegotiation: { mode: { pin: "2026-07-28" } } },
              ),
          ),
          (opened) => driver("close the app's MCP client", () => opened.close()).pipe(Effect.orDie),
        );
        const transport = new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { "x-test-member": member } },
        });
        yield* driver("connect to the skills test app", () => client.connect(transport));
        const skills = new SkillsClient(client);
        const use = <A>(operation: string, action: () => Promise<A>) => driver(operation, action);
        return {
          supported: skills.supported,
          list: use("list the app's skills", () => skills.list()),
          get: (uri: string) => use(`get ${uri}`, () => skills.get(uri)),
          file: (skill: Parameters<SkillsClient["read"]>[0], ref?: string) =>
            use(`read ${ref ?? "SKILL.md"} of ${skill.uri}`, () => skills.read(skill, ref)),
          read: (uri: string) => use(`read ${uri}`, () => client.readResource({ uri })),
          tools: use("list the app's tools", () => client.listTools()),
          call: (name: string, args: Record<string, unknown>) =>
            use(`call ${name}`, () => client.callTool({ name, arguments: args })),
        };
      });
    const raw = (headers: Readonly<Record<string, string>>) =>
      http
        .execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeaders({ "x-test-member": "ada", ...headers }),
            HttpClientRequest.bodyText(
              JSON.stringify({ jsonrpc: "2.0", id: 1, method: "skills/list", params: {} }),
              headers["content-type"] ?? "application/json",
            ),
          ),
        )
        .pipe(
          Effect.map((response) => response.status),
          Effect.orDie,
        );
    const http = yield* HttpClient.HttpClient;
    return { as: connect, logged: app.logged, raw };
  });
