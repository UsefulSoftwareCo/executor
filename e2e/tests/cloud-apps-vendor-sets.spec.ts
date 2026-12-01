import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const Redeployed = Schema.Struct({ app: Deployed });

const pingApp = (version: string) => [
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const Ping = Tool.make("ping", { description: "Answers at once", success: Schema.String }).annotate(
  Tool.Readonly,
  true,
);

const Tools = Toolkit.make(Ping);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed(${JSON.stringify(`pong ${version}`)}) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "vendor-sets",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "vendor-sets",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      },
      null,
      2,
    ),
  },
];

layer(HostedLive, { excludeTestServices: true })("Cloud vendor sets kept", (it) => {
  it.effect(
    scenarios.cloudAppsVendorSetsKept.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const organization = actors.organization.id;
          const prefix = `/api/organizations/${organization}`;
          const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
            name: "Cloud vendor sets kept",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Token, issued);
          const name = `Vendor sets ${randomUUID().slice(0, 8)}`;
          const deploy = (version: string, existing?: string) =>
            Effect.gen(function* () {
              const deployed = yield* api.request(
                actors.owner,
                "POST",
                existing === undefined
                  ? `${prefix}/apps/deploy`
                  : `${prefix}/apps/${existing}/deploy`,
                existing === undefined
                  ? { name, files: pingApp(version) }
                  : { files: pingApp(version) },
              );
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              return existing === undefined
                ? yield* body(Deployed, deployed)
                : (yield* body(Redeployed, deployed)).app;
            });
          const client = yield* mcp.connect(key.key, "cloud-apps-vendor-sets", {
            organization,
            mode: "model",
          });
          const ping = (label: string, slug: string) =>
            Effect.gen(function* () {
              const started = Date.now();
              const result = yield* client.use(label, (client, signal) =>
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
              return {
                label,
                ms: Date.now() - started,
                answered: JSON.stringify(result.structuredContent).slice(0, 600),
              };
            });
          const first = yield* deploy("v1");
          const cold = yield* ping(
            "The first call starts the app with its build's vendor set",
            first.slug,
          );
          const second = yield* deploy("v2", first.id);
          const redeployed = yield* ping(
            "The call after its redeploy starts the new build",
            second.slug,
          );
          yield* evidence.json("vendor-sets-kept.json", { cold, redeployed });
          expect(
            cold.answered,
            "an app started while this deploy ships no vendor set still loads the set its build names",
          ).toContain("pong v1");
          expect(redeployed.answered, "and so does its next build").toContain("pong v2");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 600_000 },
  );
});
