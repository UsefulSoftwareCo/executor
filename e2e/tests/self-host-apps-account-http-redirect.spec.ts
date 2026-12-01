import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { redirectOrigins } from "../support/redirect-origins.ts";

const redirectProbeApp = (start: string, hosts: ReadonlyArray<string>) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "redirect-probe",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({ name: "Redirecting service", label: "API key", hosts: ${JSON.stringify(hosts)} })
export const accounts = Accounts.declare({ user: { key: Key } })

const Fetched = Schema.Struct({ status: Schema.optional(Schema.Number), body: Schema.optional(Schema.String), error: Schema.optional(Schema.String) })
const Fetch = Tool.make("fetch", { parameters: Schema.Struct({ path: Schema.String }), success: Fetched }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Fetch)
const ToolsLive = Tools.toLayer({
  fetch: ({ path }) =>
    Effect.gen(function*() {
      const account = yield* accounts.user.key.mine
      const response = yield* account.http.get(${JSON.stringify(start)} + path)
      return { status: response.status, body: yield* response.text }
    }).pipe(Effect.catch((error: any) => Effect.succeed({ error: String(error._tag) })))
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "redirect-probe",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const Fetched = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      value: Schema.Struct({
        status: Schema.optional(Schema.Number),
        body: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
      }),
    }),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Self-host account.http redirects", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountHttpRedirect.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, agent, setAudience, linkKey } = yield* selfHostAppsHostSetup;
          const origins = yield* redirectOrigins;
          const app = yield* deploy(
            actors.owner,
            `Redirect probe ${randomUUID().slice(0, 8)}`,
            redirectProbeApp(origins.start.origin, [origins.start.host, origins.declared.host]),
          );
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.member, app.id, "key", `redirect-probe-${app.slug}`);
          const asMember = yield* agent(actors.member, "member");
          const fetched = (step: string, path: string) =>
            Effect.map(
              asMember.tool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].fetch`, input: { path } } },
                Fetched,
              ),
              (called) => called.execution.value.value,
            );

          yield* origins.reset;
          expect(
            yield* fetched("A redirect off the declared hosts", "/to-elsewhere"),
            "account.http refuses a hop to a host the provider does not declare",
          ).toEqual({ error: "AccountUnavailable" });
          expect(
            (yield* origins.received).filter((entry) => entry.origin === "collector"),
            "nothing reached the undeclared origin",
          ).toEqual([]);

          yield* origins.reset;
          expect(
            yield* fetched("A redirect within the starting origin", "/same"),
            "the token is kept within the origin the request started on",
          ).toEqual({ status: 200, body: "final" });

          yield* origins.reset;
          expect(
            yield* fetched("A redirect to another declared host", "/to-declared"),
            "the other declared host is reached without the token",
          ).toEqual({ status: 401, body: "needs a signed address" });
          expect(
            (yield* origins.received).filter(
              (entry) => entry.origin !== "start" && origins.credentialed(entry),
            ),
            "no credential header went to any origin but the starting one",
          ).toEqual([]);
          expect(
            yield* fetched("The account after that refusal", "/same"),
            "the other host's refusal did not count against the token",
          ).toEqual({ status: 200, body: "final" });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
