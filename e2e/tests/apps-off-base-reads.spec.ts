import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule } from "effect";
import { randomBytes, randomUUID } from "node:crypto";
import { Api } from "../support/api.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { HostedLive, TestLive, withCase, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const readsOf = (path: string) =>
  Effect.gen(function* () {
    const evidence = yield* Evidence;
    const request = (yield* evidence.requests).filter((entry) => entry.path === path).at(-1);
    if (request === undefined)
      return yield* Effect.die(new Error(`No request evidence for ${path}`));
    return yield* readsOfTrace(request.traceId);
  });

const readsOfTrace = (traceId: string) =>
  Effect.gen(function* () {
    const telemetry = yield* Telemetry;
    return yield* telemetry.query(traceId).pipe(
      Effect.flatMap((result) => {
        const names = result.data.map(({ span }) => span.operationName);
        return names.includes("sdk.apps.get")
          ? Effect.succeed({
              traceId,
              names,
              statements: result.data
                .filter(({ span }) => span.operationName === "sql.execute")
                .map(({ span }) => String(span.tags["db.query.text"] ?? "")),
            })
          : Effect.fail(new Error("The request's trace must reach the collector"));
      }),
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
    );
  });

const pinBaseReads = (reads: Effect.Success<ReturnType<typeof readsOf>>) => {
  expect(
    reads.names,
    "with the platform off, an app saved but never deployed is read once, as before the platform, not read again from the described list",
  ).not.toContain("sdk.apps.list");
  expect(
    reads.statements.filter((text) => text.includes("apps_host")),
    "with the platform off, nothing reads the app host's tables",
  ).toEqual([]);
};

layer(TestLive, { excludeTestServices: true })("Local with the platform off", (it) => {
  it.effect(scenarios.localAppsOffBaseReads.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const saved = yield* session.send(
          "POST",
          "/v1/apps",
          {
            owner: "local",
            name: `Off saved ${randomUUID().slice(0, 8)}`,
            files: todaysFormatPing("off"),
          },
          headers,
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const id = (saved.body as { readonly id: string }).id;
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${id}?owner=local`, undefined, headers)
            .pipe(Effect.ignore),
        );
        const traceId = randomBytes(16).toString("hex");
        const read = yield* session.send("GET", `/v1/apps/${id}?owner=local`, undefined, {
          ...headers,
          traceparent: `00-${traceId}-${randomBytes(8).toString("hex")}-01`,
        });
        expect(read.status, JSON.stringify(read.body)).toBe(200);
        const reads = yield* readsOfTrace(traceId);
        yield* evidence.json("off-base-reads.json", reads);
        pinBaseReads(reads);
      }),
    ),
  );
});

layer(HostedLive, { excludeTestServices: true })("Self-host with the platform off", (it) => {
  it.effect(scenarios.selfHostAppsOffBaseReads.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const saved = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name: `Off saved ${randomUUID().slice(0, 8)}`,
          files: todaysFormatPing("off"),
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const id = (saved.body as { readonly id: string }).id;
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${id}`).pipe(Effect.ignore),
        );
        const read = yield* api.request(actors.owner, "GET", `${prefix}/apps/${id}`);
        expect(read.status, JSON.stringify(read.body)).toBe(200);
        const reads = yield* readsOf(`${prefix}/apps/${id}`);
        yield* evidence.json("off-base-reads.json", reads);
        pinBaseReads(reads);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
