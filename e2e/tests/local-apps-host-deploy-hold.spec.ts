import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Redacted, Schema } from "effect";
import { Api, body, type RequestFailed } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target, type Response } from "../support/platform.ts";
import { settingApp } from "../support/setting-app.ts";
import { scenarios } from "../test-plan.ts";

const pages = "/dashboard/api/apps-host/apps";
const Versioned = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
  version: Schema.Struct({ build: Schema.String }),
});
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      version: Schema.NullOr(Schema.String),
      outcome: Schema.String,
    }),
  ),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
  }),
});
const Health = Schema.Struct({
  health: Schema.Struct({
    startFailure: Schema.NullOr(Schema.Struct({ reason: Schema.String, message: Schema.String })),
  }),
});

type Send = (
  method: "GET" | "POST" | "PUT",
  path: string,
  payload?: unknown,
) => Effect.Effect<Response, RequestFailed>;

const duringDeploy = (
  name: string,
  operation: (send: Send, app: string) => Effect.Effect<Response, RequestFailed>,
  answered: "during" | "draining",
  greeting?: string,
) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
      session.send(method, path, payload, headers);
    const first = yield* body(
      Versioned,
      yield* send("POST", "/v1/apps/deploy", {
        owner: "local",
        name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
        files: settingApp(false),
      }),
    );
    const app = first.app.id;
    yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app}`).pipe(Effect.ignore));
    const began = Date.now();
    const deploying = yield* Effect.forkChild(
      send("POST", "/v1/apps/deploy", { owner: "local", app, files: settingApp(true) }).pipe(
        Effect.map((answer) => ({ answer, endedAt: Date.now() })),
      ),
    );
    yield* Effect.sleep("2 seconds");
    const during = yield* operation(send, app);
    const answeredAt = Date.now();
    const { answer, endedAt } = yield* Fiber.join(deploying);
    const deployed = yield* body(Versioned, answer);
    const read = yield* send("GET", `/api/apps/${app}/records/calls`);
    const health = yield* body(Health, read);
    const failed = (yield* body(Calls, read)).calls.filter(
      (call) =>
        call.version === deployed.version.build &&
        (call.outcome === "crashed" || call.outcome === "error"),
    );
    yield* evidence.json("deploy-hold.json", {
      operation: { status: during.status, body: during.body },
      deploy: answer.status,
      deployMs: endedAt - began,
      operationAnsweredAfterMs: answeredAt - began,
      health,
      failed,
    });
    if (answered === "during")
      expect(
        answeredAt < endedAt,
        "the operation was answered while the deploy was still running, so the two overlapped",
      ).toBe(true);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(
      { startFailure: health.health.startFailure, failed },
      "the new version's first start after the deploy is not cut short by the operation",
    ).toEqual({ startFailure: null, failed: [] });
    if (greeting === undefined) return;
    const client = yield* (yield* McpClient).connect(target.apiKey, "local-apps-host-deploy-hold");
    const path = `tools[${JSON.stringify(first.app.slug)}].greeting`;
    let reply = yield* client.use("greeting", (c, signal) =>
      c.callTool({ name: "call", arguments: { calls: { path, input: {} } } }, undefined, {
        signal,
      }),
    );
    const pending = Schema.decodeUnknownOption(Pending)(reply.structuredContent);
    if (pending._tag === "Some")
      reply = yield* client.use("approve greeting", (c, signal) =>
        c.callTool(
          {
            name: "resume",
            arguments: {
              requestId: pending.value.requestId,
              response: { action: "accept", content: {} },
            },
          },
          undefined,
          { signal },
        ),
      );
    expect(
      (yield* Schema.decodeUnknownEffect(Called)(reply.structuredContent)).execution.value.value,
      "the restart the save asked for ran on the new version, which reads the saved value",
    ).toBe(greeting);
  }).pipe(Effect.provide(McpClient.layer));

layer(TestLive, { excludeTestServices: true })("Local app host, a deploy's hold", (it) => {
  it.effect(
    scenarios.localAppsHostSettingCheckDuringDeploy.title,
    (context) =>
      withCase(
        context,
        duringDeploy(
          "Check during deploy",
          (send, app) => send("POST", `${pages}/${app}/settings/GREETING/check`, {}),
          "during",
        ),
      ),
    120_000,
  );

  it.effect(
    scenarios.localAppsHostSettingSavedDuringDeploy.title,
    (context) =>
      withCase(
        context,
        duringDeploy(
          "Save during deploy",
          (send, app) => send("PUT", `${pages}/${app}/settings/GREETING`, { value: "hi" }),
          "draining",
          "hi",
        ),
      ),
    120_000,
  );

  it.effect(
    scenarios.localAppsHostHealthDuringDeploy.title,
    (context) =>
      withCase(
        context,
        duringDeploy(
          "Health during deploy",
          (send, app) => send("GET", `/api/apps/${app}/records/calls`),
          "during",
        ),
      ),
    120_000,
  );
});
