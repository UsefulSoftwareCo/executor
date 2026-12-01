import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import {
  agentAndPerson,
  appFiles,
  fromOutside,
  linkGoogle,
  registerOAuthClient,
} from "../support/google-apps.ts";
import { Target } from "../support/platform.ts";

const inboxUri = "ui://mcp-apps-inbox/inbox.html";

const Inbox = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({ id: Schema.String, subject: Schema.String, from: Schema.String }),
  ),
});

layer(TestLive, { excludeTestServices: true })(
  "Local MCP Apps through Executor's gateway",
  (it) => {
    it.effect(scenarios.localAppsMcpAppsLostThroughGateway.title, (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const agent = yield* agentAndPerson("mcp-apps");
          const target = yield* Target;
          const mcp = yield* McpClient;
          const origin = agent.target.metadata.origin;
          const emulator = yield* googleEmulator({
            name: `mcp-apps-${crypto.randomUUID().slice(0, 8)}`,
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

          const inbox = yield* agent.succeeded(Inbox)(
            "List the inbox through call",
            app.slug,
            "list_inbox",
            {
              max: 5,
            },
          );
          expect(inbox.messages.map((message) => message.subject).sort()).toEqual([
            "Lunch on Friday",
            "Quarterly plan",
          ]);

          const executor = yield* mcp.connect(target.apiKey, "mcp-apps-through-gateway");
          const listed = yield* executor.use("List Executor's own tools", (client, signal) =>
            client.listTools(undefined, { signal }),
          );
          const path = `tools[${JSON.stringify(app.slug)}].list_inbox`;
          const searched = yield* executor.use("Search for the inbox tool", (client, signal) =>
            client.callTool(
              { name: "search", arguments: { namespace: app.slug, query: "inbox" } },
              undefined,
              {
                signal,
              },
            ),
          );
          const described = yield* executor.use("Describe the inbox tool", (client, signal) =>
            client.callTool({ name: "describe", arguments: { paths: [path] } }, undefined, {
              signal,
            }),
          );
          const called = yield* executor.use("Call the inbox tool directly", (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path, input: { max: 5 } } } },
              undefined,
              {
                signal,
              },
            ),
          );
          yield* agent.evidence.json("what-an-agent-sees.json", {
            tools: listed.tools.map((tool) => ({ name: tool.name, _meta: tool._meta ?? null })),
            searched: searched.structuredContent,
            described: described.structuredContent,
            called: { structuredContent: called.structuredContent, _meta: called._meta ?? null },
          });

          expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
            ["call", "describe", "execute", "resume", "search", "skills"].sort(),
          );
          for (const tool of listed.tools)
            expect(JSON.stringify(tool._meta ?? {})).not.toContain("ui");
          expect(JSON.stringify(searched.structuredContent)).toContain("list_inbox");
          expect(JSON.stringify(searched.structuredContent)).not.toContain(inboxUri);
          expect(JSON.stringify(described.structuredContent)).toContain("list_inbox");
          expect(JSON.stringify(described.structuredContent)).not.toContain(inboxUri);
          expect(JSON.stringify(described.structuredContent)).not.toContain("resourceUri");
          expect(JSON.stringify(called.structuredContent)).toContain("Lunch on Friday");
          expect(JSON.stringify(called)).not.toContain(inboxUri);

          const appMcp = yield* fromOutside(origin, app.id, "/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${Redacted.value(target.apiKey)}`,
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "resources/read",
              params: { uri: inboxUri },
            }),
          });
          yield* agent.evidence.json("app-mcp-from-outside.json", {
            status: appMcp.status,
            text: appMcp.text.slice(0, 500),
          });
          expect(appMcp.status).not.toBe(200);
          expect(appMcp.text).not.toContain("text/html;profile=mcp-app");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );
  },
);
