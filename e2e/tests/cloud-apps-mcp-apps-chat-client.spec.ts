import { expect, layer } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { reveal } from "../support/failure-text.ts";
import { McpClient } from "../support/mcp-client.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import { appFiles } from "../support/google-apps.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { expectRenderedRows, renderInHostFrame } from "../support/mcp-app-frame.ts";
import { connectMcpApps, mcpAppMimeType, probeMcp } from "../support/mcp-apps-client.ts";

const inboxUri = "ui://mcp-apps-inbox/inbox.html";
const largeUri = "ui://mcp-apps-sizes/large.html";
const largeBytes = 2_000_000;
const largeHead =
  '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Large</title></head><body><p id="filler" hidden>';
const largeTail = "</p><p>Two million bytes.</p></body></html>";
const fillerLength = largeBytes - largeHead.length - largeTail.length;
const largePage = largeHead + "x".repeat(fillerLength) + largeTail;
const pacedSteps = [1, 2, 3, 4];

const sizesApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpSchema, McpServer, Tool, Toolkit } from "effect/ai"

const largeUri = ${JSON.stringify(largeUri)}
const mimeType = ${JSON.stringify(mcpAppMimeType)}
const largePage = ${JSON.stringify(largeHead)} + "x".repeat(${fillerLength}) + ${JSON.stringify(largeTail)}
const steps = ${JSON.stringify(pacedSteps)}

const Large = McpServer.resource({
  uri: largeUri,
  name: "Large",
  description: "A page of two million bytes.",
  mimeType,
  content: Effect.succeed({ contents: [{ uri: largeUri, mimeType, text: largePage }] })
})

const Paced = Tool.make("paced_count", {
  description: "Counts to four, half a second apart, telling the caller each step as progress.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({ steps: Schema.Array(Schema.Finite) }),
  dependencies: [McpSchema.McpRequestContext]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Meta, { ui: { resourceUri: largeUri } })

const Tools = Toolkit.make(Paced)

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer
    return {
      paced_count: () =>
        Effect.gen(function* () {
          const request = yield* McpSchema.McpRequestContext
          const token = request.requestMetadata?.progressToken
          for (const step of steps) {
            yield* Effect.sleep("600 millis")
            if (typeof token === "string" || typeof token === "number")
              yield* server.notifications["notifications/progress"]({
                progressToken: token,
                progress: step,
                total: steps.length,
                message: "step " + step
              })
          }
          return { steps }
        })
    }
  })
)

export const app = Layer.mergeAll(
  McpServer.toolkit(Tools).pipe(Layer.provide(ToolsLive)),
  Large
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: ${JSON.stringify(name)},
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28]
    })
  )
)
`,
  },
];

const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const ResourceMetadata = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.Array(Schema.String),
});
const ServerMetadata = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.String,
  code_challenge_methods_supported: Schema.Array(Schema.String),
});

const getJson = (url: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const response = yield* (yield* HttpClient.HttpClient).get(url);
      return { status: response.status, body: yield* response.json };
    }),
  ).pipe(Effect.provide(FetchHttpClient.layer));

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

layer(HostedLive, { excludeTestServices: true })("Cloud MCP Apps as a chat client", (it) => {
  it.effect(scenarios.cloudAppsMcpAppsAsAChatClientShowsIt.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, setAudience, agent } = yield* selfHostAppsHostSetup;
        const origin = (yield* Target).metadata.origin;
        const evidence = yield* Evidence;
        const browser = yield* Browser;
        const oauth = yield* McpOAuth;
        const member = actors.member;

        const inventory = yield* body(
          Inventory,
          yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
        );
        const emulator = yield* googleEmulator({
          name: `cloud-chat-${randomUUID().slice(0, 8)}`,
          redirectUri: inventory.accountSetup.redirectUri,
        });
        const email = `member-${randomUUID().slice(0, 8)}@example.com`;
        yield* emulator.addUser({ email, name: "Cloud member" });
        const subjects = ["Lunch on Friday", "Quarterly plan"];
        for (const subject of subjects)
          yield* emulator.deliver(email, {
            from: "Grace Hopper <grace@example.com>",
            to: email,
            subject,
            body: `${subject}.`,
          });
        const client = yield* body(
          Schema.Struct({ client: Created }),
          yield* api.request(actors.owner, "POST", `${prefix}/oauth-clients`, {
            issuer: emulator.base,
            clientId: emulator.client.clientId,
            clientSecret: Redacted.value(emulator.client.clientSecret),
          }),
        );
        const app = yield* deploy(
          actors.owner,
          `MCP Apps chat client ${randomUUID().slice(0, 8)}`,
          yield* appFiles("mcp-apps-inbox", emulator),
        );
        yield* setAudience(app.id, { kind: "everyone" });

        const connection = yield* body(
          Schema.Struct({ connection: Schema.String }),
          yield* api.request(
            member,
            "POST",
            `/dashboard/api/apps-host/apps/${app.id}/accounts/gmail/connections`,
          ),
        );
        const started = yield* body(
          Started,
          yield* api.request(
            member,
            "POST",
            `${prefix}/connections/${connection.connection}/oauth/start`,
            { method: "oauth", client: { id: client.client.id } },
          ),
        );
        const completed = yield* api.request(
          member,
          "POST",
          `${prefix}/connections/${connection.connection}/oauth/complete`,
          { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
        );
        expect(completed.status, JSON.stringify(completed.body)).toBe(200);
        yield* Effect.sleep("5 seconds");

        const endpoint = `${origin}/mcp/apps/${app.slug}`;
        const key = (yield* agent(member, "member")).key.key;
        const memberHeaders = {
          authorization: `Bearer ${Redacted.value(key)}`,
          "x-executor-organization": actors.organization.id,
        };
        const inbox = yield* connectMcpApps(endpoint, memberHeaders);
        const listed = yield* inbox.listTools;
        const read = yield* inbox.readResource(inboxUri);
        const called = yield* inbox.callTool("list_inbox", { max: 5 });
        const content = read.contents[0]!;
        const html = "text" in content ? content.text : "";
        yield* evidence.json("what-a-client-sees.json", {
          tools: listed.tools.map((tool) => ({ name: tool.name, _meta: tool._meta })),
          resource: read.contents.map((item) => ({
            uri: item.uri,
            mimeType: item.mimeType,
            _meta: item._meta,
            bytes: "text" in item ? Buffer.byteLength(item.text) : null,
          })),
          called,
        });
        expect(listed.tools.find((tool) => tool.name === "list_inbox")?._meta).toEqual({
          ui: { resourceUri: inboxUri },
        });
        expect(content.mimeType).toBe(mcpAppMimeType);
        expect(html).toContain("ui/notifications/tool-result");
        expect(called.isError ?? false, JSON.stringify(called.content)).toBe(false);
        const calledSubjects = (
          called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }
        ).messages.map((message) => message.subject);
        expect([...calledSubjects].sort()).toEqual(subjects);

        const rendered = yield* renderInHostFrame(html, called, { max: 5 });
        yield* evidence.attach("chat-client.png", "image/png", rendered.screenshot);
        yield* evidence.json("host-frame.json", {
          shown: rendered.shown,
          count: rendered.count,
          bridge: rendered.bridge,
          console: rendered.errors,
        });
        expectRenderedRows(rendered, calledSubjects);

        const challenge = yield* probeMcp(endpoint, {});
        const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp/apps/${app.slug}`;
        const authenticate = challenge.headers["www-authenticate"] ?? "";
        expect(challenge.status, challenge.text).toBe(401);
        expect(authenticate).toContain(`resource_metadata="${metadataUrl}"`);
        const pointed = /resource_metadata="([^"]+)"/u.exec(authenticate)?.[1] ?? "";
        const resourceRead = yield* getJson(pointed);
        expect(resourceRead.status).toBe(200);
        const resource = yield* body(ResourceMetadata, resourceRead);
        expect(resource.resource).toBe(endpoint);
        expect(resource.authorization_servers.length).toBeGreaterThan(0);
        const issuer = new URL(resource.authorization_servers[0]!);
        const serverRead = yield* getJson(
          `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
        );
        expect(serverRead.status).toBe(200);
        const server = yield* body(ServerMetadata, serverRead);
        expect(server.issuer).toBe(resource.authorization_servers[0]);
        expect(server.code_challenge_methods_supported).toContain("S256");
        yield* evidence.json("sign-in-discovery.json", {
          challenge: { status: challenge.status, wwwAuthenticate: authenticate },
          resource,
          server,
        });

        yield* browser.login(member);
        const grant = yield* oauth.authorizeApp(app.slug, undefined, member);
        const signedIn = yield* connectMcpApps(endpoint, {
          authorization: `Bearer ${reveal(grant.tokens).access_token}`,
        });
        const signedInTools = yield* signedIn.listTools;
        const signedInRead = yield* signedIn.readResource(inboxUri);
        const signedInCall = yield* signedIn.callTool("list_inbox", { max: 5 });
        expect(signedInTools.tools.map((tool) => tool.name)).toEqual(["list_inbox"]);
        expect(signedInRead.contents[0]?.mimeType).toBe(mcpAppMimeType);
        expect(signedInCall.isError ?? false, JSON.stringify(signedInCall.content)).toBe(false);
        expect(signedInCall.structuredContent).toEqual(called.structuredContent);

        const sizes = yield* deploy(
          actors.owner,
          `MCP Apps sizes ${randomUUID().slice(0, 8)}`,
          sizesApp(`mcp-apps-sizes-${randomUUID().slice(0, 8)}`),
        );
        yield* setAudience(sizes.id, { kind: "everyone" });
        yield* Effect.sleep("5 seconds");
        const sized = yield* connectMcpApps(`${origin}/mcp/apps/${sizes.slug}`, memberHeaders);
        const large = (yield* sized.readResource(largeUri)).contents[0]!;
        const largeText = "text" in large ? large.text : "";
        const progress: Array<{
          progress: number;
          total?: number | undefined;
          message?: string | undefined;
          at: number;
        }> = [];
        const calledAt = performance.now();
        const paced = yield* sized.callTool(
          "paced_count",
          {},
          {
            onprogress: (update) => {
              progress.push({ ...update, at: performance.now() });
            },
          },
        );
        const answeredAt = performance.now();
        yield* evidence.json("through-the-worker.json", {
          resource: {
            uri: large.uri,
            mimeType: large.mimeType,
            bytes: Buffer.byteLength(largeText),
            sha256: sha256(largeText),
            expectedSha256: sha256(largePage),
          },
          paced: {
            result: paced,
            progress: progress.map((update) => ({ ...update, at: update.at - calledAt })),
            answeredAfterMs: answeredAt - calledAt,
          },
        });
        expect(large.mimeType).toBe(mcpAppMimeType);
        expect(Buffer.byteLength(largeText)).toBe(largeBytes);
        expect(sha256(largeText)).toBe(sha256(largePage));
        expect(paced.isError ?? false, JSON.stringify(paced.content)).toBe(false);
        expect(paced.structuredContent).toEqual({ steps: pacedSteps });
        expect(progress.map((update) => [update.progress, update.total])).toEqual(
          pacedSteps.map((step) => [step, pacedSteps.length]),
        );
        expect(answeredAt - progress[0]!.at).toBeGreaterThan(1000);
      }).pipe(Effect.provide(Layer.mergeAll(McpOAuth.layer, McpClient.layer))),
    ),
  );
});
