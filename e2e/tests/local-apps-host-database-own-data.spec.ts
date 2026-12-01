import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Detail = Schema.Struct({
  databaseFull: Schema.NullOr(
    Schema.Struct({ bytes: Schema.Number, limit: Schema.Number, message: Schema.String }),
  ),
});
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      error: Schema.NullOr(
        Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "fills-its-own-data",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};
const files = [
  manifest,
  { path: "migrations/0001_blobs.sql", content: "CREATE TABLE blobs (data TEXT NOT NULL)" },
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Cron, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/fill", "/ping"] });
export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/fill", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (let index = 0; index < 40; index++) yield* sql\`INSERT INTO blobs (data) VALUES (\${"x".repeat(10_000)})\`;
    return HttpServerResponse.text("filled");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong"))),
  ClusterCron.make({ name: "hourly", cron: Cron.parseUnsafe("0 0 * * * *", "UTC"), execute: Effect.void }),
);
`,
  },
];

const atAddress = (origin: string, app: string, path: string, method = "GET") =>
  Effect.callback<{ readonly status: number; readonly text: string }, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method,
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString(),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

const OWN_DATA = "what is left is the app's own data, which only the app can remove";

layer(TestLive, { excludeTestServices: true })("Local app full of its own data", (it) => {
  it.effect(
    scenarios.localAppsHostDatabaseFullOwnData.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const origin = target.metadata.origin;
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Full of its own data", files },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          expect((yield* atAddress(origin, app.id, "/fill", "POST")).status).toBe(200);
          const detail = Effect.flatMap(
            session.send("GET", `/dashboard/api/apps/${app.id}`, undefined, headers),
            (response) => body(Detail, response),
          );
          const cleaned = yield* detail.pipe(
            Effect.flatMap((page) =>
              page.databaseFull?.message.includes(OWN_DATA) === true
                ? Effect.succeed(page)
                : Effect.fail("cleanup has not run yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
          );
          const refused = yield* atAddress(origin, app.id, "/ping");
          const rows = yield* Effect.flatMap(
            session.send("GET", `/api/apps/${app.id}/records/calls`, undefined, headers),
            (response) => body(Calls, response),
          );
          yield* evidence.json("own-data.json", {
            cleaned,
            refused,
            rows: rows.calls.filter((call) => call.error?.tag === "DatabaseFull"),
          });
          expect(
            cleaned.databaseFull!.bytes,
            "still over after the cleanup",
          ).toBeGreaterThanOrEqual(cleaned.databaseFull!.limit);
          expect(refused.status, "the app stays stopped").toBe(507);
          expect(refused.text, "and its caller is told the true reason").toContain(OWN_DATA);
          expect(
            rows.calls.find((call) => call.name === "database-cleanup"),
            "the owner finds when the cleanup ran and that it was not enough",
          ).toMatchObject({ outcome: "refused", error: { tag: "DatabaseFull" } });

          const job = yield* session.send(
            "POST",
            `/api/apps/${app.id}/jobs/hourly/run`,
            undefined,
            headers,
          );
          expect(job.status, "running a job of a full app is refused like a call").toBe(507);
          expect(job.body).toMatchObject({ _tag: "DatabaseFull" });
          expect(JSON.stringify(job.body)).toContain(OWN_DATA);
          const looked = yield* session.send(
            "POST",
            `/api/apps/${app.id}/database/query`,
            { sql: "SELECT count(*) AS rows FROM blobs" },
            headers,
          );
          expect(looked.status, "the owner can still read what fills it").toBe(200);

          const cleanedAt = (message: string | undefined) =>
            /cleanup last ran at (\S+?) and/u.exec(message ?? "")?.[1];
          const first = cleanedAt((yield* detail).databaseFull?.message);
          expect(first, "the cleanup's time is named").toBeDefined();
          yield* Effect.sleep("11 seconds");
          const second = cleanedAt((yield* detail).databaseFull?.message);
          expect(second, "no timer: nothing ran the cleanup again by itself").toBe(first);
          const opened = yield* session.send("GET", `/api/apps/${app.id}/runs`, undefined, headers);
          expect(opened.status).toBe(200);
          const third = cleanedAt((yield* detail).databaseFull?.message);
          expect(third, "a manager opening the app's records rechecks it").not.toBe(first);
          expect(Date.parse(third!)).toBeGreaterThan(Date.parse(first!));

          for (let index = 0; index < 5; index++) yield* atAddress(origin, app.id, "/ping");
          const refusedRows = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=request`,
              undefined,
              headers,
            ),
            (response) => body(Calls, response),
          ).pipe(Effect.map((page) => page.calls.filter((call) => call.outcome === "refused")));
          yield* evidence.json("refused-rows.json", refusedRows);
          expect(refusedRows, "refusals do not grow the records: one row an hour").toHaveLength(1);
          expect(refusedRows[0]?.error?.message).toMatch(
            /Executor refused \d+ requests in this hour while the database was full; this one row stands for all of them\./u,
          );

          const outOf = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              app: app.id,
              files: [
                ...files,
                { path: "migrations/0002_clean.sql", content: "DELETE FROM blobs" },
              ],
            },
            headers,
          );
          expect(outOf.status, JSON.stringify(outOf.body)).toBe(200);
          const answered = yield* atAddress(origin, app.id, "/ping").pipe(
            Effect.flatMap((answer) =>
              answer.status === 200 ? Effect.succeed(answer) : Effect.fail(answer),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
          );
          expect(answered.text, "a deploy that deletes its own rows is the way out").toBe("pong");
          expect((yield* detail).databaseFull).toBeNull();
        }),
      ),
    300_000,
  );
});
