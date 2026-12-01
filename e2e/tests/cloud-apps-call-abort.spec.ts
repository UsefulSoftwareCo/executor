import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { cpuBurnApp } from "../support/cpu-burn-app.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Recorded = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      startedAt: Schema.Unknown,
      outcome: Schema.String,
      via: Schema.optionalKey(Schema.NullOr(Schema.String)),
      error: Schema.NullOr(
        Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});

const counterApp = (name: string) => `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
const Bump = Tool.make("bump", { description: "Counts one more", success: Schema.Number });
const Count = Tool.make("count", { description: "Reads the count", success: Schema.Number }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Bump, Count);
const counted = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql\`CREATE TABLE IF NOT EXISTS bumps (at INTEGER)\`;
  const rows = yield* sql\`SELECT count(*) AS n FROM bumps\`;
  return Number((rows[0] as { n: number }).n);
});
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({
      bump: () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql\`CREATE TABLE IF NOT EXISTS bumps (at INTEGER)\`;
          yield* sql\`INSERT INTO bumps VALUES (\${Date.now()})\`;
          return yield* counted;
        }).pipe(Effect.orDie),
      count: () => counted.pipe(Effect.orDie),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "${name}",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`;

const counterFiles = (name: string) =>
  cpuBurnApp.map((file) =>
    file.path === "index.ts" ? { ...file, content: counterApp(name) } : file,
  );

const abortedCallSetup = (label: string) =>
  Effect.gen(function* () {
    const api = yield* Api,
      actors = yield* Actors,
      mcp = yield* McpClient;
    const organization = actors.organization.id;
    const prefix = `/api/organizations/${organization}`;
    const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
      name: label,
    });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    const key = yield* body(Token, issued);
    yield* Effect.addFinalizer(() =>
      api
        .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
        .pipe(Effect.ignore),
    );
    const client = yield* mcp.connect(
      key.key,
      `cloud-apps-${label.toLowerCase().replaceAll(" ", "-")}`,
      { organization, mode: "model" },
    );
    const deploy = (name: string) =>
      Effect.gen(function* () {
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `${label} ${name} ${randomUUID().slice(0, 8)}`,
          files: counterFiles(name),
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        return app;
      });
    const call = (app: { readonly slug: string }, tool: string) =>
      Effect.gen(function* () {
        const send = (name: string, input: Record<string, unknown>) =>
          client.use(`Call ${tool}`, (client, signal) =>
            client.callTool({ name, arguments: input }, undefined, { signal }),
          );
        let result = yield* send("call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
        });
        for (let round = 0; round < 3; round++) {
          const pending = Schema.decodeUnknownOption(
            Schema.Struct({
              status: Schema.Literal("approval-required"),
              requestId: Schema.String,
            }),
          )(result.structuredContent);
          if (pending._tag === "None") break;
          result = yield* send("resume", {
            requestId: pending.value.requestId,
            response: { action: "accept", content: {} },
          });
        }
        return JSON.stringify(result.structuredContent);
      });
    const rows = (app: { readonly id: string }) =>
      api
        .request(actors.owner, "GET", `${prefix}/apps/${app.id}/records/calls?kind=tool&limit=20`)
        .pipe(
          Effect.flatMap((response) => body(Recorded, response)),
          Effect.map((recorded) =>
            [...recorded.calls]
              .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)))
              .map((row) => [row.name, row.outcome, row.via ?? null, row.error?.tag ?? null]),
          ),
        );
    return { deploy, call, rows };
  });

layer(HostedLive, { excludeTestServices: true })("Cloud app host call abort", (it) => {
  it.effect(
    scenarios.cloudAppsCallAbortedBeforeBegin.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const evidence = yield* Evidence;
          const { deploy, call, rows } = yield* abortedCallSetup("Aborted before begin");
          const app = yield* deploy("counter");
          const bumped = yield* call(app, "bump");
          const counted = yield* call(app, "count");
          const recorded = yield* rows(app);
          yield* evidence.json("aborted-before-begin.json", { bumped, counted, recorded });
          expect(
            bumped,
            "a call that is not read-only, cut before it began, is sent once more and answers",
          ).toContain('"value":1');
          expect(counted, "and its effect is seen exactly once").toContain('"value":1');
          expect(
            recorded,
            "the approval's row, then the first attempt left no row, and the call's one row is the resend's",
          ).toEqual([
            ["bump", "approved", "call", null],
            ["bump", "ok", "resent:call", null],
            ["count", "ok", "call", null],
          ]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );

  it.effect(
    scenarios.cloudAppsCallAbortedAfterBegin.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const evidence = yield* Evidence;
          const { deploy, call, rows } = yield* abortedCallSetup("Aborted after begin");
          const writer = yield* deploy("writer");
          const reader = yield* deploy("reader");
          const bumped = yield* call(writer, "bump");
          const read = yield* call(reader, "count");
          const writerRows = yield* rows(writer);
          const readerRows = yield* rows(reader);
          yield* evidence.json("aborted-after-begin.json", {
            bumped,
            read,
            writerRows,
            readerRows,
          });
          expect(
            bumped,
            "a call that is not read-only, cut after it began, is not sent again",
          ).toContain("Retryable (unchanged call): no");
          expect(
            writerRows,
            "the approval's row, then its row, written before the cut and there afterwards, once",
          ).toEqual([
            ["bump", "approved", "call", null],
            ["bump", "crashed", "call", "StoppedByPlatform"],
          ]);
          expect(read, "a read-only call cut the same way is sent once more and answers").toContain(
            '"value":0',
          );
          expect(readerRows.map((row) => [row[1], row[2]])).toEqual([
            ["crashed", "call"],
            ["ok", "resent:call"],
          ]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );
});
