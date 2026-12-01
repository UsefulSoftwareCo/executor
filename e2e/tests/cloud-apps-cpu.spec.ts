import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { brief, stageInvocations, summarize } from "../support/cloud-invocations.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Event = Schema.Struct({
  kind: Schema.String,
  detail: Schema.String,
  copy: Schema.String,
  at: Schema.Number,
});
const Answered = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

class NotYet extends Schema.TaggedError<NotYet>()("NotYet", {}) {}

const roundsPerMs = 780_000;
const shortRounds = 300 * roundsPerMs;
const longRounds = 60_000 * roundsPerMs;

layer(HostedLive, { excludeTestServices: true })("Cloud app CPU", (it) => {
  it.effect(
    scenarios.cloudAppsCpu.title,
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
          const files = yield* readAppDirectory("packages/apps-next/test-apps/background");
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `CPU ${randomUUID().slice(0, 8)}`,
            files,
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud CPU",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-cpu", {
            organization: actors.organization.id,
            mode: "model",
          });

          const windows: Array<{ label: string; from: number; to: number; answer: unknown }> = [];
          const call = (label: string, name: string, input: unknown) =>
            Effect.gen(function* () {
              const send = (tool: string, args: unknown) =>
                client.use(label, (client, signal) =>
                  client.callTool(
                    { name: tool, arguments: args as Record<string, unknown> },
                    undefined,
                    { signal, timeout: 300_000 },
                  ),
                );
              const from = Date.now();
              let result = yield* send("call", {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input },
              });
              for (let round = 0; round < 3; round++) {
                const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
                if (pending._tag === "None") break;
                result = yield* send("resume", {
                  requestId: pending.value.requestId,
                  response: { action: "accept", content: {} },
                });
              }
              const answer = result.structuredContent ?? result.content;
              windows.push({ label, from, to: Date.now(), answer });
              yield* evidence.json(`${label}.json`, answer);
              return answer;
            });
          const valueOf = (answer: unknown) =>
            Effect.map(
              Schema.decodeUnknownEffect(Answered)(answer),
              (answered) => answered.execution.value.value,
            );
          const events = (label: string) =>
            Effect.flatMap(Effect.flatMap(call(label, "events", {}), valueOf), (value) =>
              Schema.decodeUnknownEffect(Schema.Array(Event))(value),
            );

          const startedAt = Date.now();
          yield* Effect.sleep("25 seconds");
          for (const n of [1, 2, 3]) yield* events(`quiet-${n}`);
          const short = yield* call("burn-300ms", "burn", { rounds: shortRounds });
          yield* call("burn-on-tick", "burn_on_tick", { rounds: shortRounds });
          const tickBurn = yield* Effect.flatMap(events("after-tick-burn"), (all) => {
            const found = all.find((event) => event.kind === "tick-burn");
            return found === undefined ? Effect.fail(new NotYet()) : Effect.succeed(found);
          }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }));
          const beforeLong = yield* events("before-60s");
          const longFrom = Date.now();
          const long = yield* call("burn-60s", "burn", { rounds: longRounds }).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                failed: error._tag,
                message:
                  error.cause === undefined ? String(error) : String(Redacted.value(error.cause)),
                wallMs: Date.now() - longFrom,
              }),
            ),
          );
          const next = yield* Effect.flatMap(call("after-60s", "events", {}), valueOf).pipe(
            Effect.flatMap((value) => Schema.decodeUnknownEffect(Schema.Array(Event))(value)),
            Effect.map((all) => ({ answered: true as const, all })),
            Effect.catch((error) =>
              Effect.succeed({ answered: false as const, error: String(error) }),
            ),
          );
          const endedAt = Date.now();

          const rows = yield* stageInvocations(telemetry, startedAt, endedAt).pipe(
            Effect.catch((error) => Effect.succeed({ unavailable: String(error) })),
          );
          const tickSlot = Date.parse(tickBurn.detail.split(":").slice(0, 3).join(":"));
          const near = (from: number, to: number) =>
            Array.isArray(rows)
              ? rows
                  .filter((row) => row.at >= from - 200 && row.at <= to + 1_000)
                  .map((row) => brief(row, from))
              : [];
          const copyBefore = beforeLong.at(-1)?.copy ?? null;
          const after = next.answered ? next.all : [];
          yield* evidence.json("answer.json", {
            roundsPerMs,
            shortRounds,
            longRounds,
            short,
            long,
            next,
            copies: {
              beforeLong: copyBefore,
              afterLong: after.at(-1)?.copy ?? null,
              longRecorded: after.some(
                (event) => event.kind === "burn" && event.detail.startsWith(`${longRounds}:`),
              ),
            },
            calls: windows.map((window) => ({
              label: window.label,
              wallMs: window.to - window.from,
              invocations: near(window.from, window.to),
            })),
            tick: { slot: tickBurn.detail, invocations: near(tickSlot - 1_000, tickSlot + 5_000) },
            summary: Array.isArray(rows) ? summarize(rows) : rows,
          });

          yield* valueOf(short);
          expect(next.answered, "the app answers the call after one that ran past its limit").toBe(
            true,
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    900_000,
  );
});
