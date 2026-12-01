import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { oauthSetupIssuer } from "../support/oauth-setup-issuer.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const SavedClient = Schema.Struct({ client: Schema.Struct({ id: Schema.String }) });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  message: Schema.String,
});
const Token = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ linked: Schema.Literal(true), length: Schema.Finite }),
    }),
  }),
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

layer(HostedLive, { excludeTestServices: true })("Self-host provider options", (it) => {
  it.effect(
    scenarios.selfHostAppsDeployRefusesBadSetupHelp.title,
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
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsAccountsOAuthOptions.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, startConnection } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence,
            http = yield* HttpClient.HttpClient;
          const issuer = yield* oauthSetupIssuer;
          yield* issuer.configure({ tokenRequestFormat: "json" });
          const inventory = yield* body(
            Inventory,
            yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
          );
          const clientId = `options-${randomUUID().slice(0, 8)}`;
          const clientSecret = `secret-${randomUUID()}`;
          yield* issuer.allowClient({
            clientId,
            clientSecret,
            redirect: inventory.accountSetup.redirectUri,
            methods: ["client_secret_basic", "client_secret_post"],
          });
          const saved = yield* body(
            SavedClient,
            yield* api.request(actors.owner, "POST", `${prefix}/oauth-clients`, {
              issuer: issuer.origin,
              clientId,
              clientSecret,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(
              api.request(actors.owner, "DELETE", `${prefix}/oauth-clients/${saved.client.id}`),
            ),
          );
          const files = (yield* readAppDirectory("packages/apps-next/test-apps/oauth-options"))
            .filter((file) => !file.path.endsWith(".test.ts"))
            .map((file) =>
              file.path === "index.ts"
                ? {
                    ...file,
                    content: file.content.replaceAll(
                      "https://oauth-options.invalid",
                      `${issuer.origin}/mcp`,
                    ),
                  }
                : file,
            );
          const app = yield* deploy(
            actors.owner,
            `OAuth options ${randomUUID().slice(0, 8)}`,
            files,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const { connection } = yield* startConnection(actors.member, app.id, "service");
          const started = yield* body(
            Started,
            yield* api.request(
              actors.member,
              "POST",
              `${prefix}/connections/${connection}/oauth/start`,
              { method: "oauth", client: { id: saved.client.id } },
            ),
          );
          const callbackUrl = yield* Effect.scoped(
            Effect.gen(function* () {
              const consent = yield* HttpClient.withScope(http).get(started.authorizationUrl);
              expect(consent.status).toBe(302);
              const location = consent.headers.location;
              if (location === undefined)
                return yield* Effect.die(new Error("The issuer did not redirect to the callback"));
              return location;
            }),
          ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
          const completed = yield* api.request(
            actors.member,
            "POST",
            `${prefix}/connections/${connection}/oauth/complete`,
            { callbackUrl },
          );
          const metrics = yield* issuer.metrics;
          yield* evidence.json("oauth-options.json", {
            completed: { status: completed.status, body: completed.body },
            tokenContentTypes: metrics.tokenContentTypes,
            tokenExchanges: metrics.tokenExchanges,
          });
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);
          expect(metrics.tokenExchanges, "one code exchange").toBe(1);
          expect(
            metrics.tokenContentTypes,
            "the token request went as JSON, as the provider declares",
          ).toEqual(["application/json"]);
          const member = yield* agent(actors.member, "member");
          const answered = yield* member.raw("The app reads its token", "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].token`, input: {} },
          });
          const token = yield* Schema.decodeUnknownEffect(Token)(answered.structuredContent);
          expect(token.execution.value.value.length).toBeGreaterThan(0);
        }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
