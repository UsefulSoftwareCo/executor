import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  message: Schema.String,
});

const helpApp = (provider: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "setup-help",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

export const accounts = Accounts.declare({ user: { work: ${provider} } });

const Ping = Tool.make("ping", { description: "Answers pong", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({ name: "setup-help", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }),
  ),
);
`,
  },
];

const keyWithGuide = (guide: string) =>
  `Provider.apiKey({ name: "Help", label: "API key", guide: ${JSON.stringify(guide)} })`;

const opening =
  "App build failed at the declaration stage: setup help must be Markdown with absolute https links and no HTML or images.";

const refusals = [
  [
    "a link that is not https",
    keyWithGuide("Make a key on [the keys page](http://service.example/keys)."),
    'Requirement "work" (provider "Help") method "key" guide has a link whose address does not start with https://.',
  ],
  [
    "raw HTML",
    keyWithGuide("Make a <b>new</b> key."),
    'Requirement "work" (provider "Help") method "key" guide contains raw HTML; write Markdown instead.',
  ],
  [
    "an image",
    keyWithGuide("![The keys page](https://service.example/keys.png)"),
    'Requirement "work" (provider "Help") method "key" guide contains an image; images are not shown, so link to the page instead.',
  ],
  [
    "a guide over 4,000 characters",
    keyWithGuide("a".repeat(4_001)),
    'Requirement "work" (provider "Help") method "key" guide is 4,001 characters; the limit is 4,000.',
  ],
  [
    "a field description over 1,000 characters",
    `Provider.apiKey({ name: "Help", label: "API key", fields: { api_key: { label: "API key", description: ${JSON.stringify("d".repeat(1_001))} } } })`,
    'Requirement "work" (provider "Help") method "key" field "api_key" description is 1,001 characters; the limit is 1,000.',
  ],
  [
    "a client guide over 4,000 characters",
    `Provider.oauth2({ name: "Help", authorizationUrl: "https://service.example/authorize", tokenUrl: "https://service.example/token", scopes: ["read"], clientGuide: ${JSON.stringify("c".repeat(4_001))} })`,
    'Requirement "work" (provider "Help") method "oauth" clientGuide is 4,001 characters; the limit is 4,000.',
  ],
] as const;

layer(HostedLive, { excludeTestServices: true })("Cloud setup help at deploy", (it) => {
  it.effect(
    scenarios.cloudAppsDeployRefusesBadSetupHelp.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          yield* deploy(
            actors.owner,
            `Setup help, good ${randomUUID().slice(0, 8)}`,
            helpApp(keyWithGuide("Make a key on [the keys page](https://service.example/keys).")),
          );
          for (const [label, provider, says] of refusals) {
            const name = `Setup help, ${label} ${randomUUID().slice(0, 8)}`;
            const refused = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name,
              files: helpApp(provider),
            });
            yield* evidence.json(`${label.replaceAll(/[^a-z0-9]+/gu, "-")}.json`, {
              status: refused.status,
              body: refused.body,
            });
            expect(refused.status, JSON.stringify(refused.body)).toBe(422);
            expect((yield* body(Refused, refused)).message).toBe(`${opening} ${says}`);
            const listed = yield* api.request(actors.owner, "GET", `${prefix}/apps`);
            expect(listed.status, JSON.stringify(listed.body)).toBe(200);
            expect(JSON.stringify(listed.body), `${label}: no app was left behind`).not.toContain(
              name,
            );
          }
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    15 * 60_000,
  );
});
