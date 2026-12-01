import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { saveAndDeploy } from "../support/app-authoring.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { brief, stageInvocations, summarize } from "../support/cloud-invocations.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Event = Schema.Struct({
  kind: Schema.String,
  detail: Schema.String,
  version: Schema.String,
  copy: Schema.String,
  at: Schema.Number,
  loadedAt: Schema.NullOr(Schema.Number),
  builtAt: Schema.NullOr(Schema.Number),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
type Event = typeof Event.Type;

const napSeconds = 120;
const passiveSeconds = 75;

const invocationsOf = (
  telemetry: typeof Telemetry.Service,
  from: number,
  to: number,
  events: ReadonlyArray<Event>,
) =>
  Effect.gen(function* () {
    const rows = yield* stageInvocations(telemetry, from, to);
    const ticks = events
      .filter((event) => event.kind === "tick")
      .map((tick) => {
        const slot = Date.parse(tick.detail);
        return {
          slot: tick.detail,
          version: tick.version,
          copy: tick.copy.slice(0, 8),
          invocations: rows
            .filter((row) => row.at >= slot - 1_000 && row.at <= slot + 5_000)
            .map((row) => brief(row, slot)),
        };
      });
    return { window: { from, to }, total: rows.length, summary: summarize(rows), ticks, rows };
  }).pipe(Effect.catch((error) => Effect.succeed({ unavailable: String(error) })));

layer(HostedLive, { excludeTestServices: true })("Cloud app background work", (it) => {
  it.effect(
    scenarios.cloudAppsBackground.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            telemetry = yield* Telemetry;
          const organization = actors.organization.id;
          const prefix = `/api/organizations/${organization}`;
          const source = yield* readAppDirectory("packages/apps-next/test-apps/background");
          const files = (version: string) =>
            source.map((file) =>
              file.path === "version.ts"
                ? { ...file, content: `export const version = ${JSON.stringify(version)};\n` }
                : file,
            );
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Background ${randomUUID().slice(0, 8)}`,
            files: files("v1"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          const redeploy = (version: string) =>
            Effect.gen(function* () {
              const response = yield* saveAndDeploy(actors.owner, `${prefix}/apps/${app.id}`, {
                files: files(version),
              });
              expect(response.status, `${version}: ${JSON.stringify(response.body)}`).toBe(200);
              return Date.now();
            });

          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud background",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const client = yield* mcp.connect(key.key, "cloud-apps-background", {
            organization,
            mode: "model",
          });
          const call = (name: string, input: unknown) =>
            Effect.gen(function* () {
              const send = (tool: string, args: unknown) =>
                client.use(`${name}`, (client, signal) =>
                  client.callTool(
                    { name: tool, arguments: args as Record<string, unknown> },
                    undefined,
                    { signal },
                  ),
                );
              let result = yield* send("call", {
                calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input },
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
              yield* evidence.json(`${name}.json`, result.structuredContent ?? result.content);
              return (yield* Schema.decodeUnknownEffect(Called)(result.structuredContent)).execution
                .value.value;
            });

          const startedAt = Date.now();
          yield* call("start_nap", { id: "n1", seconds: napSeconds });
          yield* call("start_retry", { id: "r1", failures: 2 });
          yield* Effect.sleep("20 seconds");
          const v2At = yield* redeploy("v2");
          yield* Effect.sleep("20 seconds");
          const v3At = yield* redeploy("v3");
          const passiveFrom = Date.now();
          yield* Effect.sleep(`${passiveSeconds} seconds`);
          const passiveTo = Date.now();
          const remaining = startedAt + (napSeconds + 15) * 1000 - Date.now();
          if (remaining > 0) yield* Effect.sleep(remaining);
          const events = (yield* Effect.flatMap(call("events", {}), (value) =>
            Schema.decodeUnknownEffect(Schema.Array(Event))(value),
          )) as ReadonlyArray<Event>;

          const ticks = events.filter(
            (event) => event.kind === "tick" && event.at > passiveFrom && event.at < passiveTo,
          );
          const lateness = ticks.map((tick) => tick.at - Date.parse(tick.detail));
          const copies = ticks.map((tick) => tick.copy);
          const firstOfCopy = new Map<string, Event>();
          for (const event of events)
            if (!firstOfCopy.has(event.copy)) firstOfCopy.set(event.copy, event);
          const starts = [...firstOfCopy.values()].map((first) => ({
            copy: first.copy.slice(0, 8),
            version: first.version,
            firstEvent: first.kind,
            moduleToLayerMs:
              first.loadedAt === null || first.builtAt === null
                ? null
                : first.builtAt - first.loadedAt,
            layerToFirstEventMs: first.builtAt === null ? null : first.at - first.builtAt,
            slotToFirstEventMs: first.kind === "tick" ? first.at - Date.parse(first.detail) : null,
          }));
          yield* evidence.json("starts.json", starts);
          yield* evidence.json(
            "invocations.json",
            yield* invocationsOf(telemetry, startedAt, passiveTo, events),
          );
          yield* evidence.json("answer.json", {
            starts,
            startedAt,
            v2At,
            v3At,
            passiveFrom,
            passiveTo,
            events,
            ticksWhileNobodyCalled: ticks.length,
            tickLatenessMs: lateness,
            copiesAcrossTicks: copies,
            coldStartsAcrossTicks: copies.filter((copy, i) => i > 0 && copy !== copies[i - 1])
              .length,
          });

          expect(
            ticks.length,
            "the job ran on its schedule while nobody called the app",
          ).toBeGreaterThanOrEqual(3);
          expect(Math.max(...lateness), "each tick ran close to its slot").toBeLessThan(10_000);

          const began = events.find((event) => event.kind === "nap-began" && event.detail === "n1");
          const ended = events.find((event) => event.kind === "nap-ended" && event.detail === "n1");
          expect(began?.version, "the nap began on the first version").toBe("v1");
          expect(ended?.version, "the nap ended on the newest version").toBe("v3");
          expect(ended!.at - began!.at, "the nap slept its whole time").toBeGreaterThanOrEqual(
            napSeconds * 1000,
          );

          const attempts = events.filter(
            (event) => event.kind === "step-attempt" && event.detail.startsWith("r1:"),
          );
          expect(
            attempts.map((event) => event.detail),
            "the failing step was tried three times",
          ).toEqual(["r1:1", "r1:2", "r1:3"]);
          for (let i = 1; i < attempts.length; i++) {
            expect(
              attempts[i]!.at - attempts[i - 1]!.at,
              `pause before attempt ${i + 1}`,
            ).toBeGreaterThanOrEqual(10_000);
          }
          expect(events.some((event) => event.kind === "step-done" && event.detail === "r1")).toBe(
            true,
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
