import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import { appFiles } from "../support/google-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";
import { Evidence } from "../support/evidence.ts";
import { expectRenderedRows, renderInHostFrame } from "../support/mcp-app-frame.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { connectMcpApps, mcpAppMimeType, probeMcp } from "../support/mcp-apps-client.ts";

const inboxUri = "ui://mcp-apps-inbox/inbox.html";
const Refusal = Schema.Struct({ error: Schema.String, message: Schema.String });
const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const SavedClient = Schema.Struct({ client: Schema.Struct({ id: Schema.String }) });
const Started = Schema.Struct({ authorizationUrl: Schema.String });

layer(HostedLive, { excludeTestServices: true })(
  "Self-host MCP Apps through the pass-through",
  (it) => {
    it.effect(scenarios.selfHostAppsMcpAppsThroughPassThrough.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, agent, setAudience, groupOf, startConnection } =
            yield* selfHostAppsHostSetup;
          const target = yield* Target;
          const evidence = yield* Evidence;
          const origin = target.metadata.origin;
          const manager = actors.owner,
            member = actors.member,
            outsider = actors.admin;

          const inventory = yield* body(
            Inventory,
            yield* api.request(manager, "GET", `${prefix}/inventory`),
          );
          const emulator = yield* googleEmulator({
            name: `self-host-inbox-${randomUUID().slice(0, 8)}`,
            redirectUri: inventory.accountSetup.redirectUri,
          });
          const email = `member-${randomUUID().slice(0, 8)}@example.com`;
          yield* emulator.addUser({ email, name: "Self-host member" });
          for (const subject of ["Lunch on Friday", "Quarterly plan"])
            yield* emulator.deliver(email, {
              from: "Grace Hopper <grace@example.com>",
              to: email,
              subject,
              body: `${subject}.`,
            });
          const saved = yield* body(
            SavedClient,
            yield* api.request(manager, "POST", `${prefix}/oauth-clients`, {
              issuer: emulator.base,
              clientId: emulator.client.clientId,
              clientSecret: Redacted.value(emulator.client.clientSecret),
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(
              api.request(manager, "DELETE", `${prefix}/oauth-clients/${saved.client.id}`),
            ),
          );

          const files = (yield* appFiles("mcp-apps-inbox", emulator)).filter(
            (file) => !file.path.startsWith("test/"),
          );
          const app = yield* deploy(manager, "MCP Apps inbox", files);
          const group = yield* groupOf(member, `Inbox users ${app.slug}`);
          yield* setAudience(app.id, { kind: "groups", groups: [group] });

          const { connection } = yield* startConnection(member, app.id, "gmail");
          const started = yield* body(
            Started,
            yield* api.request(member, "POST", `${prefix}/connections/${connection}/oauth/start`, {
              method: "oauth",
              client: { id: saved.client.id },
            }),
          );
          const completed = yield* api.request(
            member,
            "POST",
            `${prefix}/connections/${connection}/oauth/complete`,
            { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);

          const endpoint = `${origin}/mcp/apps/${app.slug}`;
          const withKey = (key: Redacted.Redacted<string>) => ({
            authorization: `Bearer ${Redacted.value(key)}`,
            "x-executor-organization": actors.organization.id,
          });
          const memberKey = (yield* agent(member, "member")).key.key;
          const client = yield* connectMcpApps(endpoint, withKey(memberKey));
          const listed = yield* client.listTools;
          expect(listed.tools.find((tool) => tool.name === "list_inbox")?._meta).toEqual({
            ui: { resourceUri: inboxUri },
          });
          const read = yield* client.readResource(inboxUri);
          expect(read.contents[0]?.mimeType).toBe(mcpAppMimeType);
          expect(read.contents[0]?._meta).toEqual({
            ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
          });
          const called = yield* client.callTool("list_inbox", { max: 5 });
          expect(called.isError ?? false, JSON.stringify(called.content)).toBe(false);
          expect(
            (called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }).messages
              .map((message) => message.subject)
              .sort(),
          ).toEqual(["Lunch on Friday", "Quarterly plan"]);
          const resource = read.contents[0]!;
          const rendered = yield* renderInHostFrame(
            "text" in resource ? resource.text : "",
            called,
            { max: 5 },
          );
          yield* evidence.attach("host-frame.png", "image/png", rendered.screenshot);
          yield* evidence.json("host-frame.json", { ...rendered, screenshot: undefined });
          expectRenderedRows(
            rendered,
            (
              called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }
            ).messages.map((message) => message.subject),
          );

          const byPath = yield* connectMcpApps(
            `${origin}/org/${actors.organization.slug}/mcp/apps/${app.slug}`,
            {
              authorization: `Bearer ${Redacted.value(memberKey)}`,
            },
          );
          expect((yield* byPath.listTools).tools.map((tool) => tool.name)).toEqual(["list_inbox"]);

          const outsiderKey = (yield* agent(outsider, "outsider")).key.key;
          const outside = yield* probeMcp(endpoint, withKey(outsiderKey));
          expect(outside.status).toBe(404);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(outside.text)).error,
          ).toBe("AppNotFound");

          const nobody = yield* probeMcp(endpoint, {
            "x-executor-organization": actors.organization.id,
          });
          expect(nobody.status).toBe(401);

          const old = yield* api.request(manager, "POST", `${prefix}/apps/deploy`, {
            name: `Today's format ${app.slug}`,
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
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
          )(old.body);
          yield* Effect.addFinalizer(() =>
            api.request(manager, "DELETE", `${prefix}/apps/${oldApp.id}`).pipe(Effect.ignore),
          );
          const managerKey = (yield* agent(manager, "manager")).key.key;
          const notNew = yield* probeMcp(`${origin}/mcp/apps/${oldApp.slug}`, withKey(managerKey));
          expect(notNew.status).toBe(409);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(notNew.text)).error,
          ).toBe("NotNewFormat");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );
  },
);
