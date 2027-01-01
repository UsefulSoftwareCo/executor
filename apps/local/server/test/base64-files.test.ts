import { expect } from "@effect/vitest";
import { checkoutCli, localHostWith, startFixedServer, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./base64-files.verifies.ts";

const Created = Schema.Struct({ id: Schema.String });
const Called = Schema.Struct({
  structuredContent: Schema.Struct({
    execution: Schema.Struct({
      value: Schema.Tuple([Schema.Struct({ ok: Schema.Literal(true), value: Created })]),
    }),
  }),
});
const Release = Schema.Struct({ version: Schema.String });
const Workspace = Schema.Struct({ files: Schema.Array(Schema.Unknown) });

const large = {
  content: Buffer.alloc(
    8 * 1024 * 1024,
    Uint8Array.from({ length: 251 }, (_, index) => 255 - index),
  ).toString("base64"),
  saved: {
    path: "ui/public/clip.bin",
    object: "2e29f192ab20b8da5679573e958d73dbe92b3851",
    size: 8 * 1024 * 1024,
  },
};
const small = {
  path: "ui/public/clip.bin",
  object: "2ff8be3ff35c6fcd7b5f5cdd6c86232346a3eab5",
  size: 5,
};

const deployable = `import { defineApp, object, query, router, string } from "apps";

const hello = query(
  { description: "Greet", input: object({}), output: string() },
  async () => "hello",
);

export default defineApp({}, { tools: router({ hello }) });
`;

const files = (content: string, encoding = "base64") => [
  { path: "index.ts", content: "export default {};\n" },
  { path: "ui/public/clip.bin", content, encoding },
];

const catalog = { package: "@clips.executor.community/clips", commit: "a".repeat(40) };

const connected = Effect.gen(function* () {
  const registry = yield* startFixedServer({});
  const host = yield* localHostWith({ registryUrl: registry.url });
  const client = yield* host.http();
  const mcp = yield* host.mcp;
  const answer = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (text) => ({ status: response.status, text })),
      ),
      Effect.scoped,
      Effect.orDie,
    );
  const local = HttpClientRequest.setUrlParam("owner", "local");
  const clips = (content: string) =>
    Effect.gen(function* () {
      const release = yield* answer(HttpClientRequest.get("/api/framework/release"));
      const { version } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Release))(
        release.text,
      ).pipe(Effect.orDie);
      return [
        { path: "index.ts", content: deployable },
        {
          path: "package.json",
          content: JSON.stringify({
            name: catalog.package,
            type: "module",
            dependencies: { apps: version },
          }),
        },
        { path: "ui/public/clip.bin", content, encoding: "base64" },
      ];
    });
  return {
    create: (name: string, content: string, encoding?: string) =>
      answer(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps"), {
          owner: "local",
          name,
          files: files(content, encoding),
        }),
      ),
    createAsAgent: (name: string, content: string) =>
      mcp.callTool("call", {
        calls: [
          {
            path: "tools.executor.appManagement.create",
            input: { body: { name, files: files(content) } },
          },
        ],
      }),
    createWithCli: (name: string, content: string, encoding: string) =>
      Effect.gen(function* () {
        const cli = yield* checkoutCli({
          host: host.baseUrl,
          files: { "files.json": JSON.stringify(files(content, encoding)) },
        });
        return yield* cli.run(["apps", "create", "--name", name, "--files", "files.json"], {
          environment: { EXECUTOR_API_KEY: Redacted.value(host.administratorCredential) },
        });
      }),
    deploy: (name: string, content: string) =>
      Effect.gen(function* () {
        return yield* answer(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            name,
            files: yield* clips(content),
          }),
        );
      }),
    publish: (content: string) =>
      Effect.gen(function* () {
        yield* registry.answer("/api/registry/source", {
          publication: {
            name: catalog.package,
            commit: catalog.commit,
            description: "Clips",
            publishedAt: "2026-01-01T00:00:00.000Z",
          },
          files: yield* clips(content),
        });
      }),
    copy: (from: string | typeof catalog, name: string) =>
      answer(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/copies"), {
          owner: "local",
          name,
          from,
        }),
      ),
    saved: (app: string) =>
      answer(HttpClientRequest.get(`/v1/apps/${app}/workspace`).pipe(local)).pipe(
        Effect.flatMap(({ text }) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(Workspace))(text),
        ),
        Effect.map((source) => source.files),
        Effect.orDie,
      ),
    apps: Effect.map(answer(HttpClientRequest.get("/v1/apps").pipe(local)), ({ text }) => text),
  };
});
const appOf = (created: { readonly text: string }) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(created.text).pipe(
    Effect.map(({ id }) => id),
    Effect.orDie,
  );
const deployedAppOf = (deployed: { readonly text: string }) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ app: Created })))(
    deployed.text,
  ).pipe(
    Effect.map(({ app }) => app.id),
    Effect.orDie,
  );

tests(declarations, {
  "saves-exact-bytes": () =>
    Effect.gen(function* () {
      const { create, createAsAgent, saved } = yield* connected;
      const direct = yield* create("From the API", large.content);
      expect({ status: direct.status, text: direct.text.slice(0, 300) }).toMatchObject({
        status: 200,
      });
      expect(yield* saved(yield* appOf(direct))).toContainEqual(large.saved);
      const called = yield* createAsAgent("From an agent", large.content);
      expect(called).toMatchObject({
        structuredContent: { execution: { value: [{ ok: true }] } },
      });
      const [{ value }] =
        Schema.decodeUnknownSync(Called)(called).structuredContent.execution.value;
      expect(yield* saved(value.id)).toContainEqual(large.saved);
    }),
  "copies-keep-bytes": () =>
    Effect.gen(function* () {
      const { create, deploy, copy, saved } = yield* connected;
      const draft = yield* create("Draft", large.content);
      const running = yield* deploy("Running", large.content);
      expect([draft.status, running.status]).toEqual([200, 200]);
      for (const [name, from] of [
        ["Draft", yield* appOf(draft)],
        ["Running", yield* deployedAppOf(running)],
      ] as const) {
        const copied = yield* copy(from, `${name} copy`);
        expect({ name, status: copied.status }).toEqual({ name, status: 200 });
        expect(yield* saved(yield* appOf(copied)), name).toContainEqual(large.saved);
      }
    }),
  "catalog-apps-keep-bytes": () =>
    Effect.gen(function* () {
      const { publish, copy, saved } = yield* connected;
      yield* publish(large.content);
      const added = yield* copy(catalog, "Clips");
      expect({ status: added.status, text: added.text.slice(0, 300) }).toMatchObject({
        status: 200,
      });
      expect(yield* saved(yield* appOf(added))).toContainEqual(large.saved);
    }),
  "decodes-other-spellings": () =>
    Effect.gen(function* () {
      const { create, createWithCli, saved } = yield* connected;
      const spellings = {
        standard: "/+8gaGk=",
        "line breaks": "/+8g\r\naGk=\r\n",
        "URL-safe": "_-8gaGk=",
        "no padding": "/+8gaGk",
        "extra padding": "/+8gaGk==",
        "much extra padding": "/+8gaGk=====",
      };
      for (const [name, content] of Object.entries(spellings)) {
        const created = yield* create(name, content);
        expect({ name, status: created.status }).toStrictEqual({ name, status: 200 });
        expect(yield* saved(yield* appOf(created)), name).toContainEqual(small);
      }
      for (const [index, encoding] of ["BASE64", " base64\n", "base64url", "base-64"].entries()) {
        const created = yield* create(`Marked ${index}`, spellings["URL-safe"], encoding);
        expect({ encoding, status: created.status }).toStrictEqual({ encoding, status: 200 });
        expect(yield* saved(yield* appOf(created)), encoding).toContainEqual(small);
      }
      const respelled = large.content.replaceAll("+", "-").replaceAll("/", "_");
      const big = yield* create("Large", respelled.replaceAll(/.{76}/gu, "$&\r\n"));
      expect(big.status).toBe(200);
      expect(yield* saved(yield* appOf(big))).toContainEqual(large.saved);
      const bigFile = yield* createWithCli("Large from a shell", respelled, "base64");
      expect({ exitCode: bigFile.exitCode, said: bigFile.rawStdout }).toMatchObject({
        exitCode: 0,
      });
      expect(yield* saved(yield* appOf({ text: bigFile.rawStdout }))).toContainEqual(large.saved);
      for (const [index, content] of Object.values(spellings).slice(2).entries()) {
        const encoding = index % 2 === 0 ? "base64" : "BASE64";
        const created = yield* createWithCli(`From a shell ${index}`, content, encoding);
        expect({ content, exitCode: created.exitCode, said: created.rawStdout }).toMatchObject({
          content,
          exitCode: 0,
        });
        expect(yield* saved(yield* appOf({ text: created.rawStdout })), content).toContainEqual(
          small,
        );
      }
    }),
  "refuses-damaged-base64": () =>
    Effect.gen(function* () {
      const { create, createAsAgent, createWithCli, apps } = yield* connected;
      const before = yield* apps;
      const damaged = {
        "cut short": "/+8ga",
        "cut inside a byte": "/+8gaGl",
        "cut inside the padding": "Zm=",
        "a data URL": "data:image/png;base64,/+8gaGk=",
        "not base64": "not base64!",
        "a large file cut short": large.content.slice(0, -3),
      };
      for (const [name, content] of Object.entries(damaged)) {
        const refused = yield* create(name, content);
        expect({ name, status: refused.status, body: JSON.parse(refused.text) }).toMatchObject({
          name,
          status: 400,
          body: {
            _tag: "RequestInvalid",
            issues: [
              {
                expected: expect.stringMatching(/^expected ui\/public\/clip\.bin to hold base64/u),
              },
            ],
          },
        });
        const called = yield* createAsAgent(name, content);
        expect(called, name).toMatchObject({
          structuredContent: {
            execution: {
              value: [
                {
                  ok: false,
                  error: {
                    message: expect.stringMatching(
                      /expected ui\/public\/clip\.bin to hold base64|files\[1\]\.content: Expected a string matching the pattern/u,
                    ),
                  },
                },
              ],
            },
          },
        });
      }
      const respelled = yield* create("respelled", "not base64!", "BASE64");
      expect(respelled.status).toBe(400);
      for (const encoding of ["base64", "BASE64"]) {
        const typed = yield* createWithCli("From a shell", damaged["cut short"], encoding);
        expect({ encoding, exitCode: typed.exitCode, said: typed.rawStdout }).toEqual({
          encoding,
          exitCode: 1,
          said: expect.stringContaining("ui/public/clip.bin is marked base64, but"),
        });
      }
      expect(yield* apps).toStrictEqual(before);
    }),
});
