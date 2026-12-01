import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Row = Schema.Struct({
  mode: Schema.String,
  slot: Schema.String,
  copy: Schema.String,
  at: Schema.Number,
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Array(Row) }),
  }),
});
const RunStarted = Schema.Struct({ run: Schema.String });
type Seen = typeof Row.Type;

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 240) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times }));

const onSchedule = (row: Seen) => /:\d\d\.000Z$/u.test(row.slot);

layer(TestLive, { excludeTestServices: true })("Local app: a job and its settings", (it) => {
  it.effect(
    scenarios.localAppsJobSettings.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (
            method: "GET" | "POST" | "PUT" | "DELETE",
            path: string,
            payload?: unknown,
          ) => session.send(method, path, payload, headers);
          const files = yield* readAppDirectory("packages/apps-next/test-apps/job-settings");
          const deploy = (name: string, every: string) =>
            Effect.gen(function* () {
              const response = yield* send("POST", "/v1/apps/deploy", {
                owner: "local",
                name,
                files: files.map((file) =>
                  file.path === "schedule.ts"
                    ? { ...file, content: `export const every = ${JSON.stringify(every)};\n` }
                    : file,
                ),
              });
              expect(response.status, JSON.stringify(response.body)).toBe(200);
              const { app } = yield* body(Deployed, response);
              yield* Effect.addFinalizer(() =>
                send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
              );
              return app;
            });
          const keptLoaded = "*/2 * * * * *";
          const letGoBetweenRuns = "*/20 * * * * *";
          const warm = yield* deploy("Job settings warm", keptLoaded);
          const cold = yield* deploy("Job settings cold", letGoBetweenRuns);

          const client = yield* mcp.connect(target.apiKey, "local-apps-job-settings");
          const seen = (slug: string) =>
            Effect.flatMap(
              client.use(`seen ${slug}`, (client, signal) =>
                client.callTool(
                  {
                    name: "call",
                    arguments: {
                      calls: { path: `tools[${JSON.stringify(slug)}].seen`, input: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              ),
              (result) =>
                Effect.map(
                  Schema.decodeUnknownEffect(Called)(result.structuredContent),
                  (called) => called.execution.value.value,
                ),
            );
          const rowsWhere = (
            slug: string,
            done: (rows: ReadonlyArray<Seen>) => boolean,
            label: string,
          ) =>
            until(
              Effect.flatMap(seen(slug), (rows) =>
                done(rows) ? Effect.succeed(rows) : Effect.fail(`${label}: not yet`),
              ),
            );

          yield* rowsWhere(
            warm.slug,
            (rows) => rows.some((row) => row.mode === "a"),
            "warm before",
          );
          yield* rowsWhere(
            cold.slug,
            (rows) => rows.some((row) => row.mode === "a"),
            "cold before",
          );

          for (const app of [warm, cold]) {
            const response = yield* send(
              "PUT",
              `/dashboard/api/apps-host/apps/${app.id}/settings/MODE`,
              { value: "b" },
            );
            expect(response.status, JSON.stringify(response.body)).toBe(200);
          }
          const changedAt = Date.now();

          const started = yield* body(
            RunStarted,
            yield* send("POST", `/api/apps/${warm.id}/jobs/read-mode/run`),
          );
          yield* evidence.json("run-now.json", started);
          const byHand = (yield* rowsWhere(
            warm.slug,
            (rows) => rows.some((row) => row.at > changedAt && !onSchedule(row)),
            "run now",
          )).filter((row) => row.at > changedAt && !onSchedule(row));

          const warmRows = yield* rowsWhere(
            warm.slug,
            (rows) => {
              const after = rows.filter((row) => row.at > changedAt && onSchedule(row));
              return after.some((row, i) => i > 0 && row.copy === after[i - 1]!.copy);
            },
            "warm after",
          );

          const coldRows = yield* rowsWhere(
            cold.slug,
            (rows) => {
              const after = rows.filter((row) => row.at > changedAt && onSchedule(row));
              return after.some((row, i) => i > 0 && row.copy !== after[i - 1]!.copy);
            },
            "cold after",
          );

          const copiesOf = (rows: ReadonlyArray<Seen>) => ({
            before: [...new Set(rows.filter((row) => row.at <= changedAt).map((row) => row.copy))],
            after: [...new Set(rows.filter((row) => row.at > changedAt).map((row) => row.copy))],
          });
          yield* evidence.json("answer.json", {
            changedAt,
            warm: { rows: warmRows, copies: copiesOf(warmRows) },
            cold: { rows: coldRows, copies: copiesOf(coldRows) },
            byHand,
          });

          expect(
            byHand.map((row) => row.mode),
            "run by hand",
          ).toEqual(byHand.map(() => "b"));
          const warmAfter = warmRows.filter((row) => row.at > changedAt && onSchedule(row));
          expect(
            warmAfter.map((row) => row.mode),
            "loaded, on its schedule",
          ).toEqual(warmAfter.map(() => "b"));
          const coldAfter = coldRows.filter((row) => row.at > changedAt && onSchedule(row));
          expect(
            coldAfter.map((row) => row.mode),
            "woken cold, on its schedule",
          ).toEqual(coldAfter.map(() => "b"));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
