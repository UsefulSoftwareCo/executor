import { expect, layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { serverControl } from "../support/server-control.ts";
import { Api } from "../support/api.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";

const manifest = (effect: boolean) => ({
  path: "package.json",
  content: JSON.stringify({
    name: "limited",
    private: true,
    type: "module",
    dependencies: effect ? { apps: "2.0.0-next.4", effect: "4.1.6" } : { apps: "2.0.0-next.4" },
  }),
});

const entry = {
  path: "index.ts",
  content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "limited", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
};

layer(TestLive, { excludeTestServices: true })("Local app host, deploy limit", (it) => {
  it.effect(scenarios.localAppsHostDeployLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (label: string, files: ReadonlyArray<unknown>) =>
          session
            .send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name: `${label} ${crypto.randomUUID().slice(0, 8)}`, files },
              headers,
            )
            .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));
        const failed = yield* deploy("Fails its build", [manifest(false), entry]);
        const first = yield* deploy("Deploys", [manifest(true), entry]);
        const refused = yield* deploy("Over the limit", [manifest(true), entry]);
        const today = yield* deploy("Today's format", todaysFormatPing("limit"));
        yield* evidence.json("deploy-limit.json", { failed, first, refused, today });
        expect(failed.status, "a failed build still counts").toBe(422);
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        expect(refused.status, JSON.stringify(refused.body)).toBe(429);
        const body = refused.body as {
          readonly _tag?: string;
          readonly retryAfterSeconds?: number;
        };
        expect(body._tag).toBe("DeployLimitReached");
        expect(body.retryAfterSeconds).toBeGreaterThan(3000);
        expect(body.retryAfterSeconds).toBeLessThanOrEqual(3600);
        expect(today.status, "a today's-format deploy is not counted").toBe(200);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployLimitRace.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (label: string) =>
          session
            .send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${label} ${crypto.randomUUID().slice(0, 8)}`,
                files: [manifest(true), entry],
              },
              headers,
            )
            .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));
        const raced = yield* Effect.all([deploy("Racing A"), deploy("Racing B")], {
          concurrency: 2,
        });
        yield* evidence.json("deploy-limit-race.json", raced);
        expect(
          raced.map((answer) => answer.status).sort(),
          "two deploys at the edge of a limit of one: exactly one is admitted",
        ).toEqual([200, 429]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostDeployLimitAfterRestart.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (label: string) =>
          session
            .send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${label} ${crypto.randomUUID().slice(0, 8)}`,
                files: [manifest(true), entry],
              },
              headers,
            )
            .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));
        const first = yield* deploy("Before the restart");
        yield* serverControl("stop");
        yield* serverControl("start");
        const afterRestart = yield* deploy("After the restart");
        yield* evidence.json("deploy-limit-after-restart.json", { first, afterRestart });
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        expect(afterRestart.status, "the count outlives the server process").toBe(429);
      }),
    ),
  );
});
