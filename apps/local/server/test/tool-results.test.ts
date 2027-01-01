import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./tool-results.verifies.ts";

const source = `import {
  defineApp,
  json,
  mutation,
  number,
  object,
  query,
  router,
  string,
  type MutationContext,
  type QueryContext,
} from "apps";

const output = object({ id: string(), note: string().optional() });
const missing = (): string | undefined => undefined;
const selected = object({ accountId: string(), input: object({}) });

export default defineApp({}, {
  tools: router({
    omitted: query({ input: object({}), output }, async () => ({ id: "a" })),
    undefinedValue: query({ input: object({}), output }, async () => ({ id: "a", note: missing() })),
    nullValue: query({ input: object({}) }, async () => ({ id: "a", note: null })),
    noSchema: query({ input: object({}) }, async () => ({
      id: "a",
      note: missing(),
      nested: { list: [{ a: 1, b: missing() }], holes: [1, missing(), , 4] },
    })),
    nestedJson: query(
      { input: object({}), output: object({ data: json() }) },
      async () => ({ data: { list: [{ a: 1, b: missing() }] } as never }),
    ),
    topLevelArray: query({ input: object({}) }, async () => [missing(), { a: 1, b: missing() }]),
    writeThenUndefined: mutation(
      { input: object({}), output },
      async ({ sql }: MutationContext<{}>) => {
        sql.exec("INSERT INTO writes (at) VALUES (?)", Date.now());
        return { id: "a", note: missing() };
      },
    ),
    read: query({ input: selected }, async () => "ok"),
    invalidOutput: mutation(
      { input: selected, output },
      async () => ({ id: missing() } as never),
    ),
    readsNothing: query({ input: object({}) }, async () => missing()),
    writesNothing: mutation({ input: object({}) }, async ({ sql }: MutationContext<{}>) => {
      sql.exec("INSERT INTO writes (at) VALUES (?)", Date.now());
    }),
    failedHandler: mutation({ input: object({}) }, async () => {
      throw new Error("InputInvalid");
    }),
    blockedByPolicy: mutation(
      { input: object({}), approval: () => "denied" },
      async ({ sql }: MutationContext<{}>) => {
        sql.exec("INSERT INTO writes (at) VALUES (?)", Date.now());
        return "wrote";
      },
    ),
    failedPolicy: mutation(
      { input: object({}), approval: () => { throw new Error("The policy failed."); } },
      async ({ sql }: MutationContext<{}>) => {
        sql.exec("INSERT INTO writes (at) VALUES (?)", Date.now());
        return "wrote";
      },
    ),
    imitatedRefusal: mutation({ input: object({}) }, async () => {
      throw Object.assign(new Error("Refused."), { _tag: "HostToolBlocked" });
    }),
    failedRead: query({ input: object({}) }, async () => {
      throw new Error("The service refused the request.");
    }),
    countWrites: query(
      { input: object({}), output: object({ count: number() }) },
      async ({ sql }: QueryContext<{}>) => ({
        count: sql.exec<{ c: number }>("SELECT count(*) AS c FROM writes").one().c,
      }),
    ),
  }),
});
`;

const migration =
  "CREATE TABLE writes (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL);\n";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Release = Schema.Struct({ version: Schema.String });
const FailedProgram = Schema.Struct({
  structuredContent: Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({ message: Schema.String }),
      toolCalls: Schema.Array(Schema.Struct({ outcome: Schema.String })),
    }),
  }),
});

const deployedApp = Effect.gen(function* () {
  const host = yield* localHost;
  const client = yield* host.http();
  const answer = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (text) => ({ status: response.status, text })),
      ),
      Effect.scoped,
      Effect.orDie,
    );
  const { version } = yield* answer(HttpClientRequest.get("/api/framework/release")).pipe(
    Effect.flatMap(({ text }) => Schema.decodeUnknownEffect(Schema.fromJsonString(Release))(text)),
    Effect.orDie,
  );
  const deployed = yield* answer(
    HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
      owner: "local",
      name: "Results",
      files: [
        { path: "index.ts", content: source },
        { path: "migrations/0001_writes.sql", content: migration },
        {
          path: "package.json",
          content: JSON.stringify({
            name: "results",
            private: true,
            type: "module",
            dependencies: { apps: version },
          }),
        },
      ],
    }),
  ).pipe(
    Effect.tap(({ status, text }) =>
      status === 200 ? Effect.void : Effect.die(new Error(`deploying answered ${status}: ${text}`)),
    ),
    Effect.flatMap(({ text }) => Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(text)),
    Effect.orDie,
  );
  const call = (tool: string, kind?: "query" | "mutation") =>
    answer(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/tools/call"), {
        app: deployed.app.id,
        tool,
        ...(kind === undefined ? {} : { kind }),
        input: {},
      }),
    ).pipe(Effect.map(({ status, text }) => ({ status, body: JSON.parse(text) as unknown })));
  return { host, call };
});

tests(declarations, {
  "rejected-input": () =>
    Effect.gen(function* () {
      const { host } = yield* deployedApp;
      const mcp = yield* host.mcp;
      const result = yield* mcp.callTool("call", {
        calls: [
          { path: "tools.results.read", input: { input: {} } },
          { path: "tools.results.invalidOutput", input: { input: {} } },
          { path: "tools.results.invalidOutput", input: { accountId: "a", input: {} } },
          { path: "tools.results.failedHandler", input: {} },
        ],
      });
      const rejected = {
        ok: false,
        error: {
          response: {
            code: "InputInvalid",
            status: 422,
            phase: "call",
            message: expect.stringContaining("accountId"),
            recovery: {
              action:
                "Change the input to the shape each problem expects, then call the tool again.",
              instructions: expect.not.stringContaining("may have changed data"),
            },
            retryable: false,
          },
        },
      };
      const uncertain = {
        ok: false,
        error: {
          response: {
            code: "ToolCallFailed",
            status: 502,
            recovery: {
              action: expect.stringContaining("Do not automatically repeat"),
              instructions: expect.stringContaining("may have changed data"),
            },
            retryable: false,
          },
        },
      };
      expect(result).toMatchObject({
        structuredContent: {
          execution: { ok: true, value: [rejected, rejected, uncertain, uncertain] },
        },
      });
    }),
  "nothing-returned-says-so": () =>
    Effect.gen(function* () {
      const { host, call } = yield* deployedApp;
      const mcp = yield* host.mcp;
      const result = yield* mcp.callTool("call", {
        calls: ["readsNothing", "writesNothing"].map((tool) => ({
          path: `tools.results.${tool}`,
          input: {},
        })),
      });
      const failed = (action: string) => ({
        ok: false,
        error: {
          response: {
            code: "ToolCallFailed",
            status: 502,
            message: expect.stringMatching(
              /The tool ran, but it returned nothing \(undefined\).*or null when it has no result\./u,
            ),
            recovery: {
              action: expect.stringContaining(action),
              instructions: expect.stringContaining("The tool ran, so any change it makes may"),
            },
            retryable: false,
          },
        },
      });
      expect(result).toMatchObject({
        structuredContent: {
          execution: {
            value: [
              failed("Correct what the tool’s code returns"),
              failed("Do not automatically repeat"),
            ],
          },
        },
      });
      expect(yield* call("countWrites"), "the tool that returned nothing did write").toMatchObject({
        status: 200,
        body: { status: "completed", value: { count: 1 } },
      });
    }),
  "failed-read-keeps-read-advice": () =>
    Effect.gen(function* () {
      const { host, call } = yield* deployedApp;
      const httpRead = yield* call("failedRead");
      const httpWrite = yield* call("failedHandler");
      const unknown = yield* call("missing");
      const mcp = yield* host.mcp;
      const exact = yield* mcp.callTool("call", {
        calls: [{ path: "tools.results.failedRead", input: {} }],
      });
      expect(httpRead).toMatchObject({
        status: 502,
        body: { recovery: { instructions: expect.not.stringContaining("may have changed data") } },
      });
      expect(httpWrite).toMatchObject({
        status: 502,
        body: { recovery: { instructions: expect.stringContaining("may have changed data") } },
      });
      expect(unknown).toMatchObject({
        status: 404,
        body: { _tag: "ToolNotFound", mayHaveWritten: true },
      });
      expect(exact).toMatchObject({
        structuredContent: {
          execution: {
            ok: true,
            value: [
              {
                ok: false,
                error: {
                  response: {
                    recovery: {
                      instructions: expect.not.stringContaining("may have changed data"),
                    },
                  },
                },
              },
            ],
          },
        },
      });
    }),
  "refused-before-running": () =>
    Effect.gen(function* () {
      const { host, call } = yield* deployedApp;
      const mcp = yield* host.mcp;
      const before = yield* call("countWrites");
      const result = yield* mcp.callTool("call", {
        calls: ["blockedByPolicy", "failedPolicy", "imitatedRefusal"].map((tool) => ({
          path: `tools.results.${tool}`,
          input: {},
        })),
      });
      const failure = (response: Record<string, unknown>) => ({ ok: false, error: { response } });
      expect(result).toMatchObject({
        structuredContent: {
          execution: {
            ok: true,
            value: [
              failure({
                code: "ToolBlocked",
                status: 403,
                recovery: {
                  action: expect.stringMatching(/^Check what the app’s approval policy requires/u),
                  instructions: expect.not.stringContaining("may have changed data"),
                },
                retryable: false,
              }),
              failure({
                code: "ToolPolicyFailed",
                status: 500,
                recovery: {
                  action:
                    "Tell the user the app’s approval policy failed, so the tool did not start.",
                  instructions: expect.not.stringContaining("may have changed data"),
                },
                retryable: false,
              }),
              failure({
                code: "ToolCallFailed",
                status: 502,
                recovery: {
                  action: expect.stringContaining("Do not automatically repeat"),
                  instructions: expect.stringContaining("may have changed data"),
                },
              }),
            ],
          },
        },
      });
      const wrongKind = yield* call("failedRead", "mutation");
      expect(wrongKind).toMatchObject({
        status: 409,
        body: {
          _tag: "ToolKindMismatch",
          message:
            "The tool “failedRead” is a query, but it was called as a mutation. Call it as a query.",
        },
      });
      expect(wrongKind.body).not.toHaveProperty("mayHaveWritten");
      expect(yield* call("countWrites")).toStrictEqual(before);
    }),
  "undefined-dropped-like-json": () =>
    Effect.gen(function* () {
      const { call } = yield* deployedApp;
      const completed = (value: unknown) => ({
        status: 200,
        body: { status: "completed", value },
      });
      const before = yield* call("countWrites");
      const results = {
        omitted: yield* call("omitted"),
        undefinedValue: yield* call("undefinedValue"),
        nullValue: yield* call("nullValue"),
        noSchema: yield* call("noSchema"),
        nestedJson: yield* call("nestedJson"),
        topLevelArray: yield* call("topLevelArray"),
        writeThenUndefined: yield* call("writeThenUndefined"),
      };
      const after = yield* call("countWrites");
      expect(results).toStrictEqual({
        omitted: completed({ id: "a" }),
        undefinedValue: completed({ id: "a" }),
        nullValue: completed({ id: "a", note: null }),
        noSchema: completed({
          id: "a",
          nested: { list: [{ a: 1 }], holes: [1, null, null, 4] },
        }),
        nestedJson: completed({ data: { list: [{ a: 1 }] } }),
        topLevelArray: completed([null, { a: 1 }]),
        writeThenUndefined: completed({ id: "a" }),
      });
      expect({ before, after }).toStrictEqual({
        before: completed({ count: 0 }),
        after: completed({ count: 1 }),
      });
    }),
  "failed-program-names-finished-calls": () =>
    Effect.gen(function* () {
      const { host } = yield* deployedApp;
      const mcp = yield* host.mcp;
      const failed = (code: string) =>
        Effect.gen(function* () {
          const result = yield* mcp.callTool("execute", { code });
          const { execution } = Schema.decodeUnknownSync(FailedProgram)(result).structuredContent;
          return { ...execution, message: execution.error.message };
        });
      const write = "await tools.results.writeThenUndefined({});";
      const before = "Before the program stopped,";

      const waited = yield* failed(
        `${write} ${write} await tools.results.failedRead({}).catch(() => {}); setTimeout(() => {}, 1);`,
      );
      expect(waited.message).toContain("Unknown identifier 'setTimeout'.");
      expect(waited.message).toContain(
        `${before} results.writeThenUndefined (2 times) had finished and results.failedRead had failed. Nothing was rolled back`,
      );
      expect(waited.toolCalls.map(({ outcome }) => outcome)).toEqual([
        "success",
        "success",
        "failure",
      ]);

      const refused = yield* failed(`${write} await tools.results.failedRead({});`);
      expect(refused.message).toContain("The service refused the request.");
      expect(refused.message).toContain(
        `${before} results.writeThenUndefined had finished. Nothing`,
      );

      const alone = yield* failed("await tools.results.failedRead({});");
      expect(alone.message).not.toContain(before);
      const unstarted = yield* failed("setTimeout(() => {}, 1);");
      expect(unstarted.message).not.toContain(before);
    }),
});
