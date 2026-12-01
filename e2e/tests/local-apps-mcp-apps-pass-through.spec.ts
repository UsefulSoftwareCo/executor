import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { createHash, randomBytes } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { body } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { consentValue } from "../support/consent-page.ts";
import { reveal } from "../support/failure-text.ts";
import { pairLocalOperator } from "../support/mcp-consent.ts";
import { revokeClientGrants } from "../support/mcp-connections.ts";
import { oauthCallback } from "../support/mcp-oauth.ts";
import { McpClient } from "../support/mcp-client.ts";
import { appsManifest } from "../support/apps-release.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import {
  agentAndPerson,
  appFiles,
  linkGoogle,
  registerOAuthClient,
} from "../support/google-apps.ts";
import { Target } from "../support/platform.ts";
import { expectRenderedRows, renderInHostFrame } from "../support/mcp-app-frame.ts";
import { connectMcpApps, mcpAppMimeType, probeMcp as probe } from "../support/mcp-apps-client.ts";

const inboxUri = "ui://mcp-apps-inbox/inbox.html";

const Refusal = Schema.Struct({ error: Schema.String, message: Schema.String });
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
const Registered = Schema.Struct({ client_id: Schema.NonEmptyString });
const Tokens = Schema.Struct({ access_token: Schema.NonEmptyString, token_type: Schema.String });

const exchange = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.scoped(
    Effect.gen(function* () {
      const response = yield* (yield* HttpClient.HttpClient).execute(request);
      return { status: response.status, body: yield* response.json };
    }),
  ).pipe(Effect.provide(FetchHttpClient.layer));

const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      name: Schema.NullOr(Schema.String),
      via: Schema.NullOr(Schema.String),
    }),
  ),
});

layer(TestLive, { excludeTestServices: true })("Local MCP Apps through the pass-through", (it) => {
  it.effect(scenarios.localAppsMcpAppsThroughPassThrough.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const agent = yield* agentAndPerson("mcp-apps-pass-through");
        const target = yield* Target;
        const origin = agent.target.metadata.origin;
        const apiKey = Redacted.value(target.apiKey);
        const emulator = yield* googleEmulator({
          name: `mcp-apps-pass-${crypto.randomUUID().slice(0, 8)}`,
          redirectUri: `${origin}/api/oauth/callback`,
        });
        const ada = {
          email: `ada-${crypto.randomUUID().slice(0, 8)}@example.com`,
          name: "Ada Lovelace",
        };
        yield* emulator.addUser(ada);
        for (const subject of ["Lunch on Friday", "Quarterly plan"])
          yield* emulator.deliver(ada.email, {
            from: "Grace Hopper <grace@example.com>",
            to: ada.email,
            subject,
            body: `${subject}.`,
          });
        const oauthClient = yield* registerOAuthClient(agent, emulator);
        const app = yield* agent.deploy("Deploy the MCP Apps inbox", {
          name: "MCP Apps inbox",
          files: yield* appFiles("mcp-apps-inbox", emulator),
        });
        yield* Effect.addFinalizer(() =>
          agent.send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
        );
        yield* linkGoogle(agent, emulator, {
          app: app.id,
          oauthClient,
          email: ada.email,
          requirement: "gmail",
          scope: "user",
          label: "Work Gmail",
        });

        const endpoint = `${origin}/mcp/apps/${app.slug}`;
        const client = yield* connectMcpApps(endpoint, { authorization: `Bearer ${apiKey}` });
        const listed = yield* client.listTools;
        const tool = listed.tools.find((entry) => entry.name === "list_inbox");
        const read = yield* client.readResource(inboxUri);
        const called = yield* client.callTool("list_inbox", { max: 5 });
        yield* agent.evidence.json("what-a-client-sees.json", {
          tool,
          resource: read.contents.map((content) => ({
            ...content,
            text: "text" in content ? content.text.length : null,
          })),
          called,
        });
        expect(listed.tools.map((entry) => entry.name)).toEqual(["list_inbox"]);
        expect(tool?._meta).toEqual({ ui: { resourceUri: inboxUri } });
        const content = read.contents[0]!;
        expect(content.uri).toBe(inboxUri);
        expect(content.mimeType).toBe(mcpAppMimeType);
        expect(content._meta).toEqual({
          ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        });
        expect("text" in content ? content.text : "").toContain("ui/notifications/tool-result");
        expect(called.isError ?? false, JSON.stringify(called.content)).toBe(false);
        const subjects = (
          called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }
        ).messages
          .map((message) => message.subject)
          .sort();
        expect(subjects).toEqual(["Lunch on Friday", "Quarterly plan"]);
        const rendered = yield* renderInHostFrame("text" in content ? content.text : "", called, {
          max: 5,
        });
        yield* agent.evidence.attach("host-frame.png", "image/png", rendered.screenshot);
        yield* agent.evidence.json("host-frame.json", { ...rendered, screenshot: undefined });
        expectRenderedRows(
          rendered,
          (
            called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }
          ).messages.map((message) => message.subject),
        );

        const recorded = yield* Effect.flatMap(
          agent.send("GET", `/api/apps/${app.id}/records/calls?kind=mcp&limit=50`),
          (response) => Schema.decodeUnknownEffect(Calls)(response.body),
        );
        yield* agent.evidence.json("records.json", recorded.calls);
        const methods = recorded.calls
          .filter((call) => call.via === "pass-through")
          .map((call) => call.name);
        expect(methods).toEqual(
          expect.arrayContaining(["tools/list", "resources/read", "tools/call"]),
        );

        const nobody = yield* probe(endpoint, {});
        expect(nobody.status).toBe(401);
        expect(nobody.headers["www-authenticate"] ?? "").toContain(
          `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/apps/${app.slug}"`,
        );

        const authenticate = nobody.headers["www-authenticate"] ?? "";
        const pointed = /resource_metadata="([^"]+)"/u.exec(authenticate)?.[1] ?? "";
        const resourceRead = yield* exchange(HttpClientRequest.get(pointed));
        expect(resourceRead.status).toBe(200);
        const resource = yield* body(ResourceMetadata, resourceRead);
        expect(resource.resource).toBe(endpoint);
        expect(resource.authorization_servers).toEqual([`${origin}/api/auth`]);
        const issuer = new URL(resource.authorization_servers[0]!);
        const serverRead = yield* exchange(
          HttpClientRequest.get(
            `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
          ),
        );
        expect(serverRead.status).toBe(200);
        const server = yield* body(ServerMetadata, serverRead);
        expect(server.issuer).toBe(resource.authorization_servers[0]);
        expect(server.code_challenge_methods_supported).toContain("S256");
        yield* agent.evidence.json("sign-in-discovery.json", {
          challenge: { status: nobody.status, wwwAuthenticate: authenticate },
          resource,
          server,
        });

        const state = randomBytes(24).toString("hex");
        const verifier = randomBytes(32).toString("base64url");
        const receiver = yield* oauthCallback(state);
        const registration = yield* exchange(
          HttpClientRequest.post(server.registration_endpoint).pipe(
            HttpClientRequest.bodyJsonUnsafe({
              client_name: "Local MCP Apps client",
              redirect_uris: [receiver.url],
              token_endpoint_auth_method: "none",
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
            }),
          ),
        );
        expect(registration.status, JSON.stringify(registration.body)).toBe(201);
        const { client_id: clientId } = yield* body(Registered, registration);
        const operator = yield* pairLocalOperator;
        yield* revokeClientGrants(operator, () => [clientId]);
        const authorization = new URL(server.authorization_endpoint);
        authorization.search = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: receiver.url,
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256",
          scope: "mcp offline_access",
          resource: endpoint,
          state,
        }).toString();
        const browser = yield* Browser;
        yield* browser.omitNetworkTrace;
        yield* browser.login(operator);
        yield* browser.use("Open the client's sign-in for the app", (page) =>
          page.goto(authorization.href),
        );
        yield* browser.use("The page names the client", (page) =>
          page.getByText("Local MCP Apps client", { exact: true }).waitFor(),
        );
        expect(
          yield* browser.use("The page names the app's own MCP server", (page) =>
            consentValue(page, "Access"),
          ),
        ).toBe(`The app ${app.slug}'s own MCP server`);
        yield* browser.use("Connect", (page) =>
          page.getByRole("button", { name: "Connect", exact: true }).click(),
        );
        const code = yield* receiver.code;
        const exchanged = yield* exchange(
          HttpClientRequest.post(server.token_endpoint).pipe(
            HttpClientRequest.bodyUrlParams({
              grant_type: "authorization_code",
              client_id: clientId,
              code: reveal(code),
              code_verifier: verifier,
              redirect_uri: receiver.url,
              resource: endpoint,
            }),
          ),
        );
        expect(exchanged.status).toBe(200);
        const tokens = yield* body(Tokens, exchanged);
        const signedIn = yield* connectMcpApps(endpoint, {
          authorization: `Bearer ${tokens.access_token}`,
        });
        const signedInTools = yield* signedIn.listTools;
        const signedInRead = yield* signedIn.readResource(inboxUri);
        const signedInCall = yield* signedIn.callTool("list_inbox", { max: 5 });
        yield* agent.evidence.json("what-a-signed-in-client-sees.json", {
          tools: signedInTools.tools.map((entry) => entry.name),
          resource: signedInRead.contents.map((content) => content.mimeType),
          called: signedInCall,
        });
        expect(signedInTools.tools.map((entry) => entry.name)).toEqual(["list_inbox"]);
        expect(signedInRead.contents[0]?.mimeType).toBe(mcpAppMimeType);
        expect(signedInCall.isError ?? false, JSON.stringify(signedInCall.content)).toBe(false);
        expect(signedInCall.structuredContent).toEqual(called.structuredContent);

        const unknown = yield* probe(
          `${origin}/mcp/apps/no-such-app-${crypto.randomUUID().slice(0, 8)}`,
          {
            authorization: `Bearer ${apiKey}`,
          },
        );
        expect(unknown.status).toBe(404);
        expect(
          (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(unknown.text)).error,
        ).toBe("AppNotFound");

        const old = yield* agent.send("POST", "/v1/apps/deploy", {
          owner: "local",
          name: `Today's format ${crypto.randomUUID().slice(0, 8)}`,
          files: [
            {
              path: "index.ts",
              content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
            },
            appsManifest,
          ],
        });
        expect(old.status, JSON.stringify(old.body)).toBe(200);
        const oldApp = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) }),
        )(old.body);
        yield* Effect.addFinalizer(() =>
          agent.send("DELETE", `/v1/apps/${oldApp.app.id}`).pipe(Effect.orDie),
        );
        const notNew = yield* probe(`${origin}/mcp/apps/${oldApp.app.slug}`, {
          authorization: `Bearer ${apiKey}`,
        });
        expect(notNew.status).toBe(409);
        expect(
          (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(notNew.text)).error,
        ).toBe("NotNewFormat");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
