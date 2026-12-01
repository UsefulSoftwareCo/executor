import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { oauthSetupIssuer } from "../support/oauth-setup-issuer.ts";
import { clientCredentialsIssuer, machineClient } from "../support/client-credentials-issuer.ts";
import { Target } from "../support/platform.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const CompletedAtOnce = Schema.Struct({
  status: Schema.Literal("completed"),
  account: Schema.Struct({ id: Schema.String }),
});

const machineApp = (origin: string) => `import { Accounts, Provider } from "apps";
import { Effect, Layer, Redacted, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";

export const accounts = Accounts.declare({
  user: {
    service: Provider.oauth2({
      name: "Machine reporting",
      tokenUrl: ${JSON.stringify(`${origin}/token`)},
      scopes: ["reports:read"],
      grant: "client_credentials",
      tokenEndpointAuthMethod: "client_secret_basic",
      method: "machine",
      hosts: [${JSON.stringify(new URL(origin).host)}],
    }),
  },
});

const Token = Tool.make("token", {
  description: "Whether the member's linked account gives this app a token",
  success: Schema.Struct({ linked: Schema.Boolean, length: Schema.Finite }),
  dependencies: [HttpClient.HttpClient],
}).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Token);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({
      token: () =>
        Effect.flatMap(accounts.user.service.mine, (account) =>
          Effect.map(account.credential, (credential) => ({ linked: true, length: Redacted.value(credential.token).length })),
        ).pipe(Effect.orDie),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({ name: "machine-in-user-slot", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }),
  ),
);
`;
const Token = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ linked: Schema.Literal(true), length: Schema.Finite }),
    }),
  }),
});

const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

type Connected = Effect.Success<ReturnType<McpClient["Service"]["connect"]>>;

const tool = (client: Connected, label: string, name: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    let result = yield* client.use(label, (client, signal) =>
      client.callTool({ name, arguments: args }, undefined, { signal }),
    );
    for (let round = 1; round <= 5; round++) {
      const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
      if (pending._tag === "None") return result.structuredContent ?? null;
      const requestId = pending.value.requestId;
      result = yield* client.use(`${label}: approve`, (client, signal) =>
        client.callTool(
          { name: "resume", arguments: { requestId, response: { action: "accept", content: {} } } },
          undefined,
          { signal },
        ),
      );
    }
    return result.structuredContent ?? null;
  });

layer(TestLive, { excludeTestServices: true })("Local OAuth options", (it) => {
  it.effect(scenarios.localAppsAccountsOAuthOptions.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          http = yield* HttpClient.HttpClient;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const post = (path: string, payload: unknown) =>
          session.send("POST", path, payload, headers);
        const issuer = yield* oauthSetupIssuer;
        yield* issuer.configure({ tokenRequestFormat: "json" });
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
        const deployed = yield* post("/v1/apps/deploy", {
          owner: "local",
          name: "OAuth options",
          files,
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );

        const connection = yield* body(
          Created,
          yield* post("/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "service", scope: "user" },
          }),
        );
        const started = yield* body(
          Started,
          yield* post("/v1/account-connections/oauth/start", {
            connection: connection.id,
            owner: "local",
            method: "oauth",
            redirectUri: `${target.metadata.origin}/api/oauth/callback`,
          }),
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
        const completed = yield* post("/v1/account-connections/oauth/complete", {
          connection: connection.id,
          owner: "local",
          callbackUrl,
        });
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

        const client = yield* mcp.connect(target.apiKey, "local-apps-oauth-options");
        const answered = yield* tool(client, "The app reads its token", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].token`, input: {} },
        });
        const token = yield* Schema.decodeUnknownEffect(Token)(answered);
        expect(token.execution.value.value.length).toBeGreaterThan(0);
      }).pipe(Effect.provide(FetchHttpClient.layer), Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsAccountsMachineInUserSlot.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const post = (path: string, payload: unknown) =>
          session.send("POST", path, payload, headers);
        const issuer = yield* clientCredentialsIssuer;
        const manifest = (yield* readAppDirectory(
          "packages/apps-next/test-apps/oauth-options",
        )).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The oauth-options test app has no package.json"));
        const deployed = yield* post("/v1/apps/deploy", {
          owner: "local",
          name: "Machine in a user slot",
          files: [manifest, { path: "index.ts", content: machineApp(issuer.origin) }],
        });
        yield* evidence.json("deployed.json", { status: deployed.status, body: deployed.body });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const connection = yield* body(
          Created,
          yield* post("/v1/account-connections", {
            owner: "local",
            target: { app: app.id, requirement: "service", scope: "user" },
          }),
        );
        const started = yield* post("/v1/account-connections/oauth/start", {
          connection: connection.id,
          owner: "local",
          method: "machine",
          label: "Reporting",
          client: machineClient,
        });
        yield* evidence.json("started.json", { status: started.status, body: started.body });
        expect(started.status, JSON.stringify(started.body)).toBe(200);
        yield* body(CompletedAtOnce, started);
        expect((yield* issuer.metrics).requests, "one token request, no browser").toBe(1);
        const client = yield* mcp.connect(target.apiKey, "local-apps-machine-in-user-slot");
        const answered = yield* tool(client, "The app reads the member's machine token", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].token`, input: {} },
        });
        const token = yield* Schema.decodeUnknownEffect(Token)(answered);
        expect(token.execution.value.value.length).toBeGreaterThan(0);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
