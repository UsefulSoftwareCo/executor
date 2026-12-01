import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Progress = Schema.Struct({
  marked: Schema.Finite,
  size: Schema.NullOr(Schema.Finite),
  error: Schema.NullOr(Schema.String),
});
const piece = 64 * 1024;
const Called = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
    toolCalls: Schema.Array(Schema.Struct({ outcome: Schema.String })),
  }),
});
const told = (answer: unknown) => Schema.decodeUnknownSync(Called)(answer).execution;
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

layer(HostedLive, { excludeTestServices: true })("Cloud app file limits", (it) => {
  it.effect(
    scenarios.cloudAppsFilesLimits.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `File limits ${randomUUID().slice(0, 8)}`,
            files: yield* readAppDirectory("packages/apps-next/test-apps/files"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud file limits",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-files-limits", {
            organization: actors.organization.id,
            mode: "model",
          });
          const call = (label: string, tool: string, input: unknown) =>
            Effect.gen(function* () {
              const send = (name: string, args: unknown) =>
                client.use(label, (client, signal) =>
                  client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                    signal,
                    timeout: 300_000,
                  }),
                );
              const from = Date.now();
              let result = yield* send("call", {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input },
              });
              for (let round = 0; round < 3; round++) {
                const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
                if (pending._tag === "None") break;
                result = yield* send("resume", {
                  requestId: pending.value.requestId,
                  response: { action: "accept", content: {} },
                });
              }
              const answer = {
                wallMs: Date.now() - from,
                answer: result.structuredContent ?? null,
              };
              yield* evidence.json(`${label}.json`, answer);
              return answer;
            });

          const bursts = [
            yield* call("burst-1", "burst", { count: 10 }),
            yield* call("burst-2", "burst", { count: 10 }),
          ];
          const longAppend = yield* call("long-append", "long_append", {});
          const progress = [];
          for (const wait of [0, 30, 60]) {
            if (wait > 0) yield* Effect.sleep(`${wait} seconds`);
            progress.push({ after: wait, ...(yield* call(`progress-${wait}`, "progress", {})) });
          }
          yield* evidence.json("answer.json", { bursts, longAppend, progress });
          for (const burst of bursts) {
            const execution = told(burst.answer);
            expect(
              execution.toolCalls.map((entry) => entry.outcome),
              JSON.stringify(burst),
            ).toEqual(["success"]);
            expect(execution.value, JSON.stringify(burst)).toEqual({
              ok: true,
              value: Array(10).fill("ok"),
            });
          }
          const cut = told(longAppend.answer);
          const cutShown = JSON.stringify(longAppend);
          expect(
            cut.toolCalls.map((entry) => entry.outcome),
            cutShown,
          ).toEqual(["failure"]);
          expect(cut.value.ok, cutShown).toBe(false);
          expect(JSON.stringify(cut.value), cutShown).toContain(
            "The app did not start answering within 60 s, Executor's limit for the time to an app's first response header",
          );
          expect(longAppend.wallMs, cutShown).toBeGreaterThanOrEqual(60_000);
          const readings = progress.map((reading) => ({
            after: reading.after,
            ...Schema.decodeUnknownSync(Progress)(told(reading.answer).value.value),
          }));
          const shown = JSON.stringify(readings);
          const [first] = readings;
          expect(first!.error, shown).toBeNull();
          expect(first!.marked, shown).toBeGreaterThan(0);
          expect(first!.marked, shown).toBeLessThan(128);
          expect([first!.marked * piece, (first!.marked + 1) * piece], shown).toContain(
            first!.size,
          );
          for (const reading of readings)
            expect({ ...reading, after: first!.after }, shown).toEqual(first);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    900_000,
  );
});
