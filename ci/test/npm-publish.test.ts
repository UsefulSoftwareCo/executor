import { createServer } from "node:http";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConfigProvider, Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { npmPublish } from "../src/implementation/npm-publish.ts";
import declarations from "./npm-publish.verifies.ts";

const name = "npm-publish-probe";
const version = "1.0.0";
type Answer = { readonly status: number; readonly error: string } | "accept" | "hang" | "drop";
interface Held {
  readonly integrity: string;
  readonly tag: string;
}
interface Case {
  readonly identity: Answer;
  readonly token?: Answer;
  readonly stored?: boolean;
  readonly holds?: (sent: Held) => Held;
}

const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encoded({})}.${encoded({ repository_visibility: "private" })}.signature`;
const Sent = Schema.fromJsonString(
  Schema.Struct({
    "dist-tags": Schema.Record(Schema.String, Schema.String),
    versions: Schema.Record(
      Schema.String,
      Schema.Struct({ dist: Schema.Struct({ integrity: Schema.String }) }),
    ),
  }),
);

const startRegistry = (scenario: Case) =>
  Effect.acquireRelease(
    Effect.callback<{ url: string; publishes: Array<string>; close: () => void }>((resume) => {
      const publishes: Array<string> = [];
      let held: Held | undefined;
      const server = createServer((request, response) => {
        const chunks: Array<Buffer> = [];
        const send = (status: number, body: unknown) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(body));
        };
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const path = (request.url ?? "/").split("?")[0] ?? "/";
          if (path === "/identity") return send(200, { value: jwt });
          if (path.includes("/oidc/token/exchange/")) return send(201, { token: "exchanged" });
          if (request.method === "GET" && held !== undefined && path === `/${name}/${version}`)
            return send(200, { dist: { integrity: held.integrity } });
          if (request.method === "GET" && held !== undefined && path.endsWith("/dist-tags"))
            return send(200, { [held.tag]: version });
          if (request.method !== "PUT") return send(404, { error: "not found" });
          const token = (request.headers.authorization ?? "").replace("Bearer ", "");
          publishes.push(token);
          const sent = Schema.decodeUnknownSync(Sent)(Buffer.concat(chunks).toString("utf8"));
          const now = {
            integrity: sent.versions[version]?.dist.integrity ?? "",
            tag: Object.keys(sent["dist-tags"])[0] ?? "",
          };
          const answer = token === "stored" ? (scenario.token ?? "accept") : scenario.identity;
          if (answer === "accept") held = now;
          else if (scenario.holds !== undefined) held = scenario.holds(now);
          if (answer === "accept") return send(201, { ok: true });
          if (answer === "hang") return;
          if (answer === "drop") return request.socket.destroy();
          return send(answer.status, { error: answer.error });
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        const close = () => {
          server.closeAllConnections();
          server.close();
        };
        resume(Effect.succeed({ url: `http://127.0.0.1:${port}`, publishes, close }));
      });
    }),
    (server) => Effect.sync(() => server.close()),
  );

const publish = (scenario: Case) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const server = yield* startRegistry(scenario);
    const directory = yield* fs.makeTempDirectoryScoped();
    const npmrc = path.join(directory, "user.npmrc");
    yield* fs.writeFileString(
      path.join(directory, "package.json"),
      JSON.stringify({ name, version }),
    );
    const stored = scenario.stored ?? true;
    yield* fs.writeFileString(
      npmrc,
      stored ? `//${new URL(server.url).host}/:_authToken=\${NPM_TOKEN}\n` : "",
    );
    const env = {
      GITHUB_ACTIONS: "true",
      ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url}/identity?v=1`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request",
      NPM_TOKEN: stored ? "stored" : "",
      NPM_CONFIG_USERCONFIG: npmrc,
      NPM_CONFIG_CACHE: path.join(directory, "cache"),
      NPM_CONFIG_FETCH_TIMEOUT: "1500",
    };
    const packed = yield* processes.string(
      ChildProcess.make("npm", ["pack", directory, "--pack-destination", directory, "--json"], {
        env,
        extendEnv: true,
      }),
    );
    const [file] = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.NonEmptyArray(Schema.Struct({ filename: Schema.String, integrity: Schema.String })),
      ),
    )(packed);
    const failure = yield* npmPublish({
      name,
      version,
      tag: "beta",
      integrity: file.integrity,
      registry: server.url,
      target: path.join(directory, file.filename),
      args: [],
      env,
      storedToken: "NPM_TOKEN",
      registryChecks: { times: 2, spacing: "20 millis" },
    }).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
      Effect.as(""),
      Effect.catch((error) => Effect.succeed(error.reason)),
    );
    return { publishes: server.publishes, failure };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie, TestClock.withLive);

const refusals: ReadonlyArray<Answer> = [
  { status: 401, error: "unauthorized probe" },
  { status: 403, error: "forbidden probe" },
  { status: 404, error: "not found probe" },
  { status: 422, error: 'package.json: "repository.url" is "", expected probe' },
];
const unclear: ReadonlyArray<Answer> = [
  "hang",
  "drop",
  { status: 500, error: "server probe" },
  { status: 503, error: "unavailable probe" },
  { status: 409, error: "conflict probe" },
  { status: 422, error: "unprocessable probe" },
  { status: 403, error: "You cannot publish over the previously published versions: probe" },
];
const shown = (answer: Answer) =>
  answer === "hang"
    ? /ETIMEDOUT|ERR_SOCKET_TIMEOUT|FETCH_ERROR|timeout/iu
    : answer === "drop"
      ? /ECONNRESET|socket hang up/iu
      : /probe/u;

tests(declarations, {
  "refused-after-sign-in": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* publish({ identity: "accept" })).toEqual({
          publishes: ["exchanged"],
          failure: "",
        });
        yield* Effect.forEach(
          refusals,
          (identity) =>
            Effect.gen(function* () {
              expect(yield* publish({ identity })).toEqual({
                publishes: ["exchanged", "stored"],
                failure: "",
              });
              const alone = yield* publish({ identity, stored: false });
              expect(alone.publishes).toEqual(["exchanged"]);
              expect(alone.failure).toMatch(shown(identity));
            }),
          { concurrency: 4 },
        );
        const both = yield* publish({
          identity: { status: 403, error: "first probe" },
          token: { status: 401, error: "second probe" },
        });
        expect(both.publishes).toEqual(["exchanged", "stored"]);
        expect(both.failure).toContain("first probe");
        expect(both.failure).toContain("E401");
      }),
    { runs: 1 },
  ),
  "unclear-answer-not-sent-again": property(
    {},
    () =>
      Effect.forEach(
        unclear,
        (identity) =>
          Effect.gen(function* () {
            expect(yield* publish({ identity, holds: (sent) => sent })).toEqual({
              publishes: ["exchanged"],
              failure: "",
            });
          }),
        { concurrency: 4, discard: true },
      ),
    { runs: 1 },
  ),
  "unclear-answer-needs-archive-and-tag": property(
    {},
    () =>
      Effect.forEach(
        unclear,
        (identity) =>
          Effect.gen(function* () {
            const cases = [
              { holds: undefined, says: "does not serve" },
              {
                holds: (sent: Held) => ({ ...sent, integrity: "sha512-other" }),
                says: "another archive",
              },
              {
                holds: (sent: Held) => ({ ...sent, tag: "latest" }),
                says: "beta names no version",
              },
            ];
            for (const { holds, says } of cases) {
              const result = yield* publish({
                identity,
                ...(holds === undefined ? {} : { holds }),
              });
              expect(result.publishes).toEqual(["exchanged"]);
              expect(result.failure).toMatch(shown(identity));
              expect(result.failure).toContain(says);
            }
          }),
        { concurrency: 4, discard: true },
      ),
    { runs: 1 },
  ),
});
