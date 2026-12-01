import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { randomBytes, randomUUID } from "node:crypto";
import { Api, body, type Session } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { TestLive, withCase } from "../support/case.ts";
import { type DeliveredSpan, Telemetry } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const source = `import { defineApp, query, mutation, router, object, number } from "apps";
export default defineApp({}, async (ctx) => {
  await ctx.cache.write([{ key: "listed", value: Date.now() }], "1 minute");
  return {
    tools: router({
      count: query({ input: object({}), output: number() }, async ({ sql }) => sql.exec("SELECT n FROM counter").one().n),
      add: mutation({ input: object({}), output: number() }, async ({ sql }) => {
        sql.exec("UPDATE counter SET n = n + 1");
        return sql.exec("SELECT n FROM counter").one().n;
      }),
    }),
  };
});`;
const migration = {
  path: "migrations/0001_counter.sql",
  content: "CREATE TABLE counter (n INTEGER NOT NULL);\nINSERT INTO counter (n) VALUES (0);\n",
};
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Counted = Schema.Struct({ status: Schema.Literal("completed"), value: Schema.Number });

layer(TestLive, { excludeTestServices: true })("App data reset resend", (it) => {
  it.effect(
    scenarios.appDataResetResend.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api;
          const target = yield* Target;
          const telemetry = yield* Telemetry;
          const http = yield* HttpClient.HttpClient;
          const session = yield* api.session();
          const bearer = `Bearer ${Redacted.value(target.apiKey)}`;
          const agent: Session = {
            ...session,
            send: (method, path, data, headers = {}) => {
              const { origin: _origin, ...rest } = headers;
              return session.send(method, path, data, { ...rest, authorization: bearer });
            },
          };
          const run = randomUUID().slice(0, 6);
          const deploy = (name: string) =>
            Effect.flatMap(
              api.request(agent, "POST", "/v1/apps/deploy", {
                owner: "local",
                name: `Resend ${run} ${name}`,
                files: [{ path: "index.ts", content: source }, appsManifest, migration],
              }),
              (response) => {
                expect(response.status, JSON.stringify(response.body).slice(0, 800)).toBe(200);
                return Effect.map(body(Deployed, response), (deployed) => deployed.app.id);
              },
            );
          const a = yield* deploy("a");
          const b = yield* deploy("b");
          for (const app of [a, b])
            yield* Effect.addFinalizer(() =>
              api.request(agent, "DELETE", `/v1/apps/${app}`).pipe(Effect.ignore),
            );
          const call = (app: string, tool: string, kind: "query" | "mutation") =>
            Effect.flatMap(
              api.request(agent, "POST", "/v1/tools/call", { app, tool, kind, input: {} }),
              (response) => {
                expect(
                  response.status,
                  `${tool}: ${JSON.stringify(response.body).slice(0, 400)}`,
                ).toBe(200);
                return Effect.map(body(Counted, response), (counted) => counted.value);
              },
            );
          const write = (label: string) =>
            Effect.gen(function* () {
              const traceId = randomBytes(16).toString("hex");
              const response = yield* api.request(
                agent,
                "POST",
                "/v1/tools/call",
                { app: a, tool: "add", kind: "mutation", input: {} },
                { traceparent: `00-${traceId}-${randomBytes(8).toString("hex")}-01` },
              );
              expect(
                response.status,
                `${label}: ${JSON.stringify(response.body).slice(0, 400)}`,
              ).toBe(200);
              return { label, traceId, value: (yield* body(Counted, response)).value };
            });
          const callSpans = (spans: ReadonlyArray<DeliveredSpan>) =>
            spans.filter((span) => span.operationName === "runtime.workerd.call");
          const unreported = (spans: ReadonlyArray<DeliveredSpan>) => [
            ...(spans.some((span) => span.operationName.startsWith("http.server "))
              ? []
              : ["its request span"]),
            ...(callSpans(spans).length > 0 ? [] : ["its runtime.workerd.call span"]),
          ];
          const wasResent = (spans: ReadonlyArray<DeliveredSpan>) =>
            callSpans(spans)[0]?.tags["executor.runtime.resent"] === "true";

          const first = yield* write("the first write");
          expect(first.value).toBe(1);
          yield* call(b, "count", "query");
          const second = yield* write("the write sent after B's call");
          expect(second.value, "the resent write ran once").toBe(2);
          const unreadable = (what: string) => () => `${what}: the collector could not be read`;
          const resentCallsToA = telemetry
            .search("runtime.workerd.call", { app: a }, { "executor.runtime.resent": "true" })
            .pipe(
              Effect.map((found) => found.data.map(({ traceId }) => traceId)),
              Effect.mapError(unreadable("the app-wide search for app A's resent calls")),
            );
          const { writes, resentToA } = yield* Effect.all(
            {
              writes: Effect.forEach(
                [first, second],
                (written) =>
                  telemetry.query(written.traceId).pipe(
                    Effect.map((found) => ({
                      ...written,
                      spans: found.data.map(({ span }) => span),
                    })),
                    Effect.mapError(
                      unreadable(`reading ${written.label} (trace ${written.traceId})`),
                    ),
                  ),
                { concurrency: "unbounded" },
              ),
              resentToA: resentCallsToA,
            },
            { concurrency: "unbounded" },
          ).pipe(
            Effect.flatMap((read) => {
              const missing = read.writes.flatMap(({ label, traceId, spans }) => {
                const absent = unreported(spans);
                return absent.length === 0
                  ? []
                  : [`${label} (trace ${traceId}) has not reported ${absent.join(" or ")}`];
              });
              const unsearched =
                missing.length > 0
                  ? []
                  : read.writes
                      .filter(
                        ({ traceId, spans }) =>
                          wasResent(spans) && !read.resentToA.includes(traceId),
                      )
                      .map(
                        ({ label, traceId }) =>
                          `the app-wide search has not reported ${label}'s resent call (trace ${traceId})`,
                      );
              const waiting = [...missing, ...unsearched];
              return waiting.length === 0 ? Effect.succeed(read) : Effect.fail(waiting.join("; "));
            }),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
          );
          const [firstCall, secondCall] = writes.map(({ spans }) => callSpans(spans)[0]?.tags);
          const resent = writes.map(({ spans }) => wasResent(spans));
          yield* Effect.logInfo(
            `APP_DATA_RESET_RESEND_CALLS ${JSON.stringify(
              writes.map(({ label, traceId, spans }) => ({
                label,
                traceId,
                wasResent: wasResent(spans),
                supervisorGapMs: callSpans(spans)[0]?.tags["executor.supervisor.gap_ms"],
              })),
            )}`,
          );
          for (const { label, spans } of writes)
            expect(
              callSpans(spans).map((span) => span.tags["executor.app.id"]),
              `${label} made exactly one call, to app A`,
            ).toEqual([a]);
          expect(
            resent[1],
            "the write sent after B's call met A's reset and was sent once more",
          ).toBe(true);
          expect(
            resentToA.toSorted(),
            "the resent calls to app A are exactly the writes whose own trace shows a resend",
          ).toEqual(
            writes
              .filter((_, index) => resent[index])
              .map(({ traceId }) => traceId)
              .toSorted(),
          );
          expect(yield* call(a, "count", "query"), "each write ran once").toBe(2);

          yield* call(b, "count", "query");
          const values: Array<number> = [];
          const request = HttpClientRequest.post(
            `${target.metadata.origin}/v1/app-data/subscribe`,
          ).pipe(
            HttpClientRequest.setHeader("authorization", bearer),
            HttpClientRequest.bodyJsonUnsafe({ app: a, name: "count", input: {} }),
          );
          const response = yield* http.execute(request);
          expect(response.status, "the subscription opens").toBe(200);
          const read = yield* response.stream.pipe(
            Stream.decodeText(),
            Stream.map((text: string) =>
              [...text.matchAll(/"value":(\d+)/g)].map((match) => Number(match[1])),
            ),
            Stream.flattenIterable,
            Stream.tap((value) =>
              Effect.gen(function* () {
                values.push(value);
                if (values.length === 1) yield* Effect.forkChild(call(a, "add", "mutation"));
              }),
            ),
            Stream.take(2),
            Stream.runDrain,
            Effect.timeout("14 seconds"),
            Effect.scoped,
            Effect.result,
          );
          yield* Effect.logInfo(
            `APP_DATA_RESET_RESEND ${JSON.stringify({
              wasResent: resent,
              supervisorGapMs: [firstCall, secondCall].map(
                (tags) => tags?.["executor.supervisor.gap_ms"],
              ),
              values,
            })}`,
          );
          expect(read._tag, `the subscription delivered ${JSON.stringify(values)}`).toBe("Success");
          expect(values).toEqual([2, 3]);

          yield* Effect.sleep("2 seconds");
          yield* call(b, "count", "query");
          const index = yield* api.request(agent, "GET", `/v1/tools/index?app=${a}`);
          expect(index.status, JSON.stringify(index.body).slice(0, 600)).toBe(200);
        }),
      ),
    { timeout: 180_000 },
  );
});
