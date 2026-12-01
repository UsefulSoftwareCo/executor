import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { scenarios } from "../test-plan.ts";

const files = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "limited",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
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
  },
];

layer(HostedLive, { excludeTestServices: true })("Self-host deploy limit", (it) => {
  it.effect(scenarios.selfHostAppsDeployLimitRace.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const deploy = (label: string) =>
          api
            .request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name: `${label} ${randomUUID().slice(0, 8)}`,
              files,
            })
            .pipe(Effect.map((answer) => ({ status: answer.status, body: answer.body })));
        const raced = yield* Effect.all([deploy("Racing A"), deploy("Racing B")], {
          concurrency: 2,
        });
        for (const answer of raced) {
          const id = (answer.body as { readonly id?: string }).id;
          if (answer.status === 200 && id !== undefined)
            yield* Effect.addFinalizer(() =>
              api.request(actors.owner, "DELETE", `${prefix}/apps/${id}`).pipe(Effect.ignore),
            );
        }
        yield* evidence.json("deploy-limit-race.json", raced);
        expect(
          raced.map((answer) => answer.status).sort(),
          "two deploys at the edge of a limit of one: exactly one is admitted",
        ).toEqual([200, 429]);
      }),
    ),
  );
});
