import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { holdingToolsApp } from "../support/openapi-holding-api.ts";
import { holdingStandInApp } from "../support/openapi-holding-standin.ts";
import { openapiToolsManifest } from "../support/openapi-tools-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Facts = Schema.Struct({
  address: Schema.Struct({ url: Schema.String, status: Schema.String }),
});
const Status = Schema.Struct({
  started: Schema.NullOr(Schema.Number),
  cancelled: Schema.NullOr(Schema.Number),
});
const Recorded = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      startedAt: Schema.String,
      durationMs: Schema.Number,
      outcome: Schema.String,
    }),
  ),
});

layer(HostedLive, { excludeTestServices: true })("Cloud OpenAPI cancel", (it) => {
  it.effect(
    scenarios.cloudAppsOpenapiCancel.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, redeploy, agent, setAudience, linkKey } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const token = `reports-${randomUUID()}`;
          const originOf = (app: { readonly id: string }) =>
            Effect.gen(function* () {
              const found = yield* body(
                Facts,
                yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/host`),
              );
              if (found.address.status !== "ready")
                return yield* Effect.fail(new Error(`The address is ${found.address.status}`));
              return new URL(found.address.url).origin;
            }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          const standIn = yield* deploy(
            actors.owner,
            `Holding reports ${suffix}`,
            holdingStandInApp({ token, api: "" }),
          );
          const origin = yield* originOf(standIn);
          yield* redeploy(actors.owner, standIn.id, holdingStandInApp({ token, api: origin }));
          const status = Effect.flatMap(HttpClient.HttpClient, (client) =>
            client.execute(HttpClientRequest.get(`${origin}/status`)),
          ).pipe(
            Effect.flatMap((response) => response.json),
            Effect.flatMap(Schema.decodeUnknownEffect(Status)),
            Effect.provide(FetchHttpClient.layer),
          );
          const app = yield* deploy(actors.owner, `Report tools ${suffix}`, [
            openapiToolsManifest,
            holdingToolsApp(origin),
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.owner, app.id, "reports", token);
          const member = yield* agent(actors.member, "member");
          const call = yield* Effect.forkChild(
            member.raw("Call the report, then stop", "call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].reports.GetReport`, input: {} },
            }),
          );
          const started = yield* status.pipe(
            Effect.filterOrFail(
              (seen) => seen.started !== null,
              () => new Error("The report's upstream has not started its body"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
          );
          const stoppedAt = Date.now();
          yield* Fiber.interrupt(call);
          const calls = api
            .request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/records/calls?kind=tool&limit=20`,
            )
            .pipe(
              Effect.flatMap((response) => body(Recorded, response)),
              Effect.map((recorded) =>
                recorded.calls.filter((row) => (row.name ?? "").includes("GetReport")),
              ),
            );
          const ended = yield* calls.pipe(
            Effect.filterOrFail(
              (rows) => rows.length > 0 && rows.every((row) => row.outcome !== "running"),
              () => new Error("The report call's record has not ended"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
            Effect.catch(() => calls),
          );
          const upstream = yield* status;
          const endedAfterStopMs = ended.map(
            (row) => Date.parse(row.startedAt) + row.durationMs - stoppedAt,
          );
          yield* evidence.json("openapi-cancel.json", {
            started: started.started,
            stoppedAt,
            calls: ended,
            endedAfterStopMs,
            upstreamCancelled: upstream.cancelled,
          });
          expect(
            ended.map((row) => row.outcome !== "running"),
            "the stopped call's record in the app has ended",
          ).toEqual([true]);
          expect(
            endedAfterStopMs.every((ms) => ms < 15_000),
            "the app's request for the stopped call ended within 15 s of the stop, not when the held upstream ends",
          ).toBe(true);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    10 * 60_000,
  );
});
