import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Schedule, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Facts = Schema.Struct({
  address: Schema.Struct({
    url: Schema.String,
    status: Schema.Literals(["ready", "pending", "failed"]),
  }),
});
const Answered = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optional(Schema.Unknown),
      error: Schema.optional(Schema.Unknown),
    }),
  }),
});
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({ name: Schema.NullOr(Schema.String), outcome: Schema.String }),
  ),
});

const files = (version: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "drained",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Effect, Layer, Schedule, Schema, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

export const access = Access.declare({ public: ["/short", "/long", "/version"] });

const version = ${JSON.stringify(version)};
const lines = (count: number) =>
  Effect.succeed(
    HttpServerResponse.stream(
      Stream.range(1, count).pipe(
        Stream.schedule(Schedule.spaced("100 millis")),
        Stream.map((line) => new TextEncoder().encode(version + " line " + line + "\\n")),
      ),
      { contentType: "text/plain" },
    ),
  );

const Slow = Tool.make("slow", { description: "Answers its version after ten seconds", success: Schema.String }).annotate(Tool.Readonly, true);
const Quick = Tool.make("quick", { description: "Answers its version after two seconds", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Slow, Quick);

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/short", lines(30)),
  HttpRouter.add("GET", "/long", lines(300)),
  HttpRouter.add("GET", "/version", Effect.succeed(HttpServerResponse.text(version))),
  McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({
      slow: () => Effect.as(Effect.sleep("10 seconds"), version),
      quick: () => Effect.as(Effect.sleep("2 seconds"), version),
    })),
    Layer.provide(McpServer.layerHttpRequestScoped({ name: "drained", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
  ),
);
`,
  },
];

const readStream = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    const decoder = new TextDecoder();
    const read = yield* Effect.result(
      Stream.runFold(
        response.stream,
        () => "",
        (text, chunk) => text + decoder.decode(chunk, { stream: true }),
      ),
    );
    const text = read._tag === "Success" ? read.success : "";
    return {
      ended: read._tag === "Success" ? ("normally" as const) : ("aborted" as const),
      lines: text.split("\n").filter((line) => line !== ""),
      endedAt: Date.now(),
    };
  }).pipe(Effect.scoped);

const readText = (url: string) =>
  Effect.flatMap(HttpClient.HttpClient, (client) =>
    Effect.flatMap(client.get(url), (response) => response.text),
  ).pipe(Effect.scoped);

layer(HostedLive, { excludeTestServices: true })("Cloud deploy drain", (it) => {
  it.effect(
    scenarios.cloudAppsDeployDrain.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const app = yield* deploy(
            actors.owner,
            `Drained ${randomUUID().slice(0, 8)}`,
            files("first"),
          );
          const facts = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/host`),
            );
            if (found.address.status === "failed")
              return yield* Effect.die(new Error("The app's address failed"));
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error("The app's address is not ready"));
            return found;
          }).pipe(Effect.retry(Schedule.spaced("5 seconds")), Effect.timeout("10 minutes"));
          const at = (path: string) => new URL(path, facts.address.url).href;
          const before = yield* readText(at("/version")).pipe(
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 }),
          );
          expect(before).toBe("first");

          const owner = yield* agent(actors.owner, "owner");
          const short = yield* Effect.forkChild(readStream(at("/short")));
          const long = yield* Effect.forkChild(readStream(at("/long")));
          yield* Effect.sleep("500 millis");
          const inFlight = (tool: string, step: string) =>
            Effect.forkChild(
              Effect.map(
                owner.raw(step, "call", {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
                }),
                (result) => ({ result: result.structuredContent, endedAt: Date.now() }),
              ),
            );
          const slow = yield* inFlight("slow", "A ten-second call in flight across the redeploy");
          const deployStartedAt = Date.now();
          const redeploying = yield* Effect.forkChild(
            api.request(actors.owner, "POST", `${prefix}/apps/${app.id}/deploy`, {
              files: files("second"),
            }),
          );
          yield* Effect.sleep("200 millis");
          const quick = yield* inFlight(
            "quick",
            "A two-second call started just after the redeploy",
          );
          const redeployed = yield* Fiber.join(redeploying);
          const deployAnsweredAt = Date.now();
          const after = yield* readText(at("/version"));
          const shortRead = yield* Fiber.join(short);
          const longRead = yield* Fiber.join(long);
          const slowRead = yield* Fiber.join(slow);
          const quickRead = yield* Fiber.join(quick);
          yield* evidence.json("deploy-drain.json", {
            redeployed: { status: redeployed.status, body: redeployed.body },
            deployMs: deployAnsweredAt - deployStartedAt,
            short: { ended: shortRead.ended, lines: shortRead.lines.length },
            long: {
              ended: longRead.ended,
              lines: longRead.lines.length,
              cutAfterMs: longRead.endedAt - deployStartedAt,
              last: longRead.lines.at(-1) ?? null,
            },
            slow: { ...slowRead, endedAfterMs: slowRead.endedAt - deployStartedAt },
            quick: { ...quickRead, endedAfterMs: quickRead.endedAt - deployStartedAt },
            after,
          });

          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          expect(shortRead, "a stream that ends before the drain arrives whole").toMatchObject({
            ended: "normally",
          });
          expect(shortRead.lines).toEqual(
            Array.from({ length: 30 }, (_, index) => `first line ${index + 1}`),
          );
          expect(longRead.ended, "on Cloud a stream still open after the drain ends cleanly").toBe(
            "normally",
          );
          expect(longRead.lines.length, "the open stream is cut").toBeLessThan(300);
          expect(
            longRead.lines.every((line, index) => line === `first line ${index + 1}`),
            "every line of the cut stream is the old version's, in order",
          ).toBe(true);
          expect(
            longRead.endedAt - deployStartedAt,
            "the open stream is cut no sooner than the 5 s drain after the redeploy began",
          ).toBeGreaterThanOrEqual(5_000);
          expect(
            longRead.endedAt,
            "the open stream is cut before the redeploy answers",
          ).toBeLessThanOrEqual(deployAnsweredAt);
          const rows = (yield* body(
            Calls,
            yield* api.request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/records/calls?kind=tool`,
            ),
          )).calls;
          const branches: Record<string, string> = {};
          for (const [tool, read] of [
            ["slow", slowRead],
            ["quick", quickRead],
          ] as const) {
            const answered = yield* Schema.decodeUnknownEffect(Answered)(read.result);
            const row = rows.find((entry) => entry.name === tool);
            branches[tool] = answered.execution.value.ok ? "answered" : (row?.outcome ?? "no row");
            expect(
              JSON.stringify(answered.execution.value),
              `${tool}: a call in flight is never answered by the new version`,
            ).not.toContain("second");
            if (answered.execution.value.ok)
              expect(
                answered.execution.value,
                `${tool}: a call that ends within the drain answers from the old version`,
              ).toEqual({ ok: true, value: "first" });
            else {
              expect(
                row?.outcome,
                `${tool}: a call still running when the drain ends is cut off, and its record says so`,
              ).toBe("cut_off");
              expect(
                answered.execution.value.value,
                `${tool}: a cut call carries no answer`,
              ).toBeUndefined();
              expect(
                JSON.stringify(answered.execution.value),
                `${tool}: a cut call is answered by neither version`,
              ).not.toContain("first");
            }
          }
          yield* evidence.json("in-flight-branches.json", branches);
          expect(after, "straight after the redeploy answers, the new version serves").toBe(
            "second",
          );
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
