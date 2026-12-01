import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { googleEmulator } from "../support/google-emulator.ts";
import { appFiles } from "../support/google-apps.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { connectMcpApps, mcpAppMimeType } from "../support/mcp-apps-client.ts";

const inboxUri = "ui://mcp-apps-inbox/inbox.html";
const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Cloud MCP Apps inbox", (it) => {
  it.effect(scenarios.cloudAppsMcpAppsInbox.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, setAudience, agent } = yield* selfHostAppsHostSetup;
        const origin = (yield* Target).metadata.origin;
        const evidence = yield* Evidence;
        const member = actors.member;

        const inventory = yield* body(
          Inventory,
          yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
        );
        const emulator = yield* googleEmulator({
          name: `cloud-inbox-${randomUUID().slice(0, 8)}`,
          redirectUri: inventory.accountSetup.redirectUri,
        });
        const email = `member-${randomUUID().slice(0, 8)}@example.com`;
        yield* emulator.addUser({ email, name: "Cloud member" });
        for (const subject of ["Lunch on Friday", "Quarterly plan"])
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
          `MCP Apps inbox ${randomUUID().slice(0, 8)}`,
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
            {
              method: "oauth",
              client: { id: client.client.id },
            },
          ),
        );
        const completed = yield* api.request(
          member,
          "POST",
          `${prefix}/connections/${connection.connection}/oauth/complete`,
          { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
        );
        expect(completed.status, JSON.stringify(completed.body)).toBe(200);

        const key = (yield* agent(member, "member")).key.key;
        const inbox = yield* connectMcpApps(`${origin}/mcp/apps/${app.slug}`, {
          authorization: `Bearer ${Redacted.value(key)}`,
          "x-executor-organization": actors.organization.id,
        });
        const listed = yield* inbox.listTools;
        const read = yield* inbox.readResource(inboxUri);
        const called = yield* inbox.callTool("list_inbox", { max: 5 });
        yield* evidence.json("what-a-client-sees-on-cloud.json", {
          tools: listed.tools,
          resource: read.contents.map((content) => ({
            uri: content.uri,
            mimeType: content.mimeType,
            _meta: content._meta,
            bytes: "text" in content ? content.text.length : null,
          })),
          called: called.structuredContent,
        });
        expect(listed.tools.find((tool) => tool.name === "list_inbox")?._meta).toEqual({
          ui: { resourceUri: inboxUri },
        });
        const content = read.contents[0]!;
        expect(content.mimeType).toBe(mcpAppMimeType);
        expect(content._meta).toEqual({
          ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
        });
        expect("text" in content ? content.text : "").toContain("ui/notifications/tool-result");
        expect(called.isError ?? false, JSON.stringify(called.content)).toBe(false);
        expect(
          (called.structuredContent as { messages: ReadonlyArray<{ subject: string }> }).messages
            .map((message) => message.subject)
            .sort(),
        ).toEqual(["Lunch on Friday", "Quarterly plan"]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
