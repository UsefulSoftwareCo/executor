import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Rows = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      statusCode: Schema.NullOr(Schema.Number),
    }),
  ),
});

const Internal = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      startedAt: Schema.Unknown,
      error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
    }),
  ),
});
const Counted = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Number)) });

const source = `import { Access } from "apps"
import { Effect, Layer, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { SqlClient } from "effect/sql"

export const access = Access.declare({ public: ["/write"] })

export const app = HttpRouter.add("POST", "/write", Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const bytes = yield* request.stream.pipe(Stream.runFold(() => 0, (total, chunk) => total + chunk.length))
  const sql = yield* SqlClient.SqlClient
  yield* sql\`CREATE TABLE IF NOT EXISTS writes (bytes INTEGER, at INTEGER)\`
  yield* sql\`INSERT INTO writes VALUES (\${bytes}, \${Date.now()})\`
  return HttpServerResponse.jsonUnsafe({ bytes })
}))
`;

const files = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "not-started",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  { path: "index.ts", content: source },
];

const write = (origin: string, app: string, payload: string) =>
  Effect.callback<
    { readonly status: number; readonly retryAfter: string | null; readonly text: string },
    Error
  >((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path: "/write",
        method: "POST",
        headers: {
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
          "content-type": "text/plain",
          "content-length": String(Buffer.byteLength(payload)),
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const retryAfter = response.headers["retry-after"];
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              retryAfter: typeof retryAfter === "string" ? retryAfter : null,
              text: Buffer.concat(chunks).toString(),
            }),
          );
        });
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(payload);
  });

const deployAndWrite = (name: string, payload: string) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const created = yield* session.send(
      "POST",
      "/v1/apps/deploy",
      { owner: "local", name, files },
      headers,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const { app } = yield* body(Deployed, created);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const answer = yield* write(target.metadata.origin, app.id, payload);
    const rows = yield* Effect.flatMap(
      session.send("GET", `/api/apps/${app.id}/records/calls?kind=request`, undefined, headers),
      (response) => body(Rows, response),
    );
    const writes = rows.calls.filter((row) => row.name === "POST /write");
    const ran = yield* Effect.flatMap(
      session.send(
        "POST",
        `/api/apps/${app.id}/database/query`,
        { sql: "SELECT count(*) FROM sqlite_master WHERE name = 'writes'" },
        headers,
      ),
      (response) => body(Counted, response),
    ).pipe(
      Effect.flatMap((table) =>
        table.rows[0]?.[0] === 0
          ? Effect.succeed(0)
          : Effect.map(
              Effect.flatMap(
                session.send(
                  "POST",
                  `/api/apps/${app.id}/database/query`,
                  { sql: "SELECT count(*) FROM writes" },
                  headers,
                ),
                (response) => body(Counted, response),
              ),
              (counted) => counted.rows[0]?.[0] ?? 0,
            ),
      ),
    );
    const internal = yield* Effect.flatMap(
      session.send(
        "GET",
        `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
        undefined,
        headers,
      ),
      (response) => body(Internal, response),
    );
    yield* evidence.json("not-started.json", { answer, writes, ran, internal });
    return { answer, writes, ran, internal: internal.calls };
  });

layer(TestLive, { excludeTestServices: true })("Local request that never began", (it) => {
  it.effect(scenarios.localAppsRequestNotStartedSentAgain.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { answer, writes, ran, internal } = yield* deployAndWrite(
          "Sent again",
          "a small public write",
        );
        expect(
          internal.map((row) => row.name),
          "the app host really was reset before the first send reached the app: the app started again after its deploy",
        ).toContain("starting");
        expect(answer.status, answer.text).toBe(200);
        expect(answer.text).toContain('"bytes":20');
        expect(writes, "the write ran exactly once, on the second send").toHaveLength(1);
        expect(writes[0]?.statusCode).toBe(200);
        expect(ran, "and the app itself recorded the write once").toBe(1);
      }),
    ),
  );

  it.effect(scenarios.localAppsRequestNotStartedTwice.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { answer, writes, ran } = yield* deployAndWrite(
          "Never began twice",
          "a small public write",
        );
        expect(answer.status, answer.text).toBe(503);
        expect(answer.retryAfter).toBe("1");
        expect(answer.text).toContain("NotStarted");
        expect(answer.text).toContain("did not run");
        expect(writes, "the app's code never ran").toEqual([]);
        expect(ran, "and the app itself recorded no write").toBe(0);
      }),
    ),
  );

  it.effect(scenarios.localAppsRequestNotStartedTooLarge.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { answer, writes, ran } = yield* deployAndWrite(
          "Too large to send again",
          "x".repeat(64 * 1024 + 1),
        );
        expect(answer.status, answer.text).toBe(503);
        expect(answer.retryAfter).toBe("1");
        expect(answer.text).toContain("NotStarted");
        expect(writes, "the app's code never ran").toEqual([]);
        expect(ran, "and the app itself recorded no write").toBe(0);
      }),
    ),
  );

  it.effect(scenarios.localAppsRequestUnrecordedNotRun.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { answer, ran } = yield* deployAndWrite("Unrecorded", "a small public write");
        expect(
          ran,
          "a write whose record could not be written runs at most once, though its app host was reset after it ran",
        ).toBeLessThanOrEqual(1);
        expect(answer.status, answer.text).toBe(503);
        expect(answer.retryAfter).toBe("1");
        expect(answer.text).toContain("NotStarted");
        expect(answer.text).toContain("could not write this call's record");
        expect(ran, "the app was not handed the write it could not record").toBe(0);
      }),
    ),
  );

  it.effect(scenarios.localAppsRequestPrunedNotSentAgain.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { answer, ran } = yield* deployAndWrite("Pruned record", "a small public write");
        expect(
          ran,
          "a write whose call record was cleaned up while it was still open runs once, though the app host was reset after it ran",
        ).toBe(1);
        expect(answer.status, answer.text).not.toBe(503);
      }),
    ),
  );
});
