import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { saveAndDeploy } from "../support/app-authoring.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { newFormatPing, todaysFormatPing } from "../support/call-time-apps.ts";
import { stageInvocations, summarize } from "../support/cloud-invocations.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});

const warmCalls = 20;
const coldCalls = 5;
const idleSeconds = 30;

interface Timed {
  readonly format: string;
  readonly kind: string;
  readonly n: number;
  readonly from: number;
  readonly wallMs: number;
  readonly answer: unknown;
  readonly traces: ReadonlyArray<string>;
}

layer(HostedLive, { excludeTestServices: true })("Cloud call time", (it) => {
  it.effect(
    scenarios.cloudAppsCallTime.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            telemetry = yield* Telemetry;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const startedAt = Date.now();
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud call time",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-call-time", {
            organization: actors.organization.id,
            mode: "model",
          });

          const calls: Array<Timed> = [];
          const ping = (format: string, slug: string, kind: string, n: number) =>
            Effect.gen(function* () {
              const before = new Set((yield* evidence.requests).map((row) => row.traceId));
              const from = Date.now();
              const result = yield* client.use(`${format} ${kind} ${n}`, (client, signal) =>
                client.callTool(
                  {
                    name: "call",
                    arguments: {
                      calls: { path: `tools[${JSON.stringify(slug)}].ping`, input: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              );
              const wallMs = Date.now() - from;
              const traces = (yield* evidence.requests)
                .filter((row) => row.path === "/mcp" && !before.has(row.traceId))
                .map((row) => row.traceId);
              calls.push({
                format,
                kind,
                n,
                from,
                wallMs,
                answer: result.structuredContent,
                traces,
              });
              yield* Schema.decodeUnknownEffect(Answered)(result.structuredContent);
            });

          for (const [format, source] of [
            ["new", newFormatPing],
            ["today", todaysFormatPing],
          ] as const) {
            const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name: `Call time ${format} ${randomUUID().slice(0, 8)}`,
              files: source("v0"),
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const app = yield* body(Deployed, deployed);
            yield* Effect.addFinalizer(() =>
              api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
            );
            yield* ping(format, app.slug, "first after deploy", 0);
            for (let n = 1; n <= warmCalls; n++) yield* ping(format, app.slug, "warm", n);
            for (let n = 1; n <= coldCalls; n++) {
              yield* Effect.sleep(`${idleSeconds} seconds`);
              yield* ping(format, app.slug, "after idle", n);
            }
            for (let n = 1; n <= coldCalls; n++) {
              const saved = yield* saveAndDeploy(actors.owner, `${prefix}/apps/${app.id}`, {
                files: source(`v${n}`),
              });
              expect(saved.status, JSON.stringify(saved.body)).toBe(200);
              yield* ping(format, app.slug, "first after redeploy", n);
            }
          }

          const traced = yield* Effect.forEach(
            calls,
            (call) =>
              Effect.map(
                Effect.forEach(
                  call.traces,
                  (trace) =>
                    telemetry.query(trace).pipe(
                      Effect.map((found) => ({
                        trace,
                        spans: found.data.map(({ span }) => span),
                      })),
                      Effect.catch((error) =>
                        Effect.succeed({ trace, unavailable: String(error) }),
                      ),
                    ),
                  { concurrency: 4 },
                ),
                (traces) => ({ ...call, answer: undefined, spans: traces }),
              ),
            { concurrency: 2 },
          );
          const rows = yield* stageInvocations(telemetry, startedAt, Date.now()).pipe(
            Effect.catch((error) => Effect.succeed({ unavailable: String(error) })),
          );
          yield* evidence.json("calls.json", traced);
          yield* evidence.json("invocations.json", {
            summary: Array.isArray(rows) ? summarize(rows) : rows,
            rows: Array.isArray(rows)
              ? rows.map(({ tags, ...row }) => ({
                  ...row,
                  traceId: tags["executor.trace_id"] ?? row.traceId,
                }))
              : [],
          });
          const byKind = Object.fromEntries(
            [...new Set(calls.map((call) => `${call.format} | ${call.kind}`))].map((key) => {
              const walls = calls
                .filter((call) => `${call.format} | ${call.kind}` === key)
                .map((call) => call.wallMs)
                .sort((a, b) => a - b);
              return [
                key,
                {
                  count: walls.length,
                  min: walls[0],
                  median: walls[Math.floor(walls.length / 2)],
                  max: walls.at(-1),
                },
              ];
            }),
          );
          yield* evidence.json("answer.json", { byKind });
          expect(calls.length).toBe(2 * (1 + warmCalls + 2 * coldCalls));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    1_500_000,
  );
});
