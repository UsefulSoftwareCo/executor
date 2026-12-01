import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Browser } from "../support/browser.ts";
import { reveal } from "../support/failure-text.ts";
import { McpClient } from "../support/mcp-client.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { connectMcpApps, probeMcp } from "../support/mcp-apps-client.ts";

const Refusal = Schema.Struct({ error: Schema.String, message: Schema.String });
const Key = Schema.Struct({ id: Schema.String, key: Schema.RedactedFromValue(Schema.String) });
const refusalOf = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(text).pipe(
    Effect.map((refusal) => refusal.error),
  );

layer(HostedLive, { excludeTestServices: true })(
  "Self-host credentials at an app's own MCP server",
  (it) => {
    it.effect(scenarios.selfHostAppsMcpPassThroughCredentials.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy } = yield* selfHostAppsHostSetup;
          const api = yield* Api,
            browser = yield* Browser,
            oauth = yield* McpOAuth;
          const origin = (yield* Target).metadata.origin;
          const owner = actors.owner;
          const files = (yield* readAppDirectory(
            "packages/apps-next/test-apps/mcp-apps-inbox",
          )).filter((file) => !file.path.startsWith("test/"));
          const first = yield* deploy(owner, "Pass-through first", files);
          const second = yield* deploy(owner, "Pass-through second", files);
          const at = (slug: string) => `${origin}/mcp/apps/${slug}`;

          yield* browser.login(owner);
          const grant = yield* oauth.authorizeApp(first.slug);
          expect(grant.resource).toBe(at(first.slug));
          const bearer = { authorization: `Bearer ${reveal(grant.tokens).access_token}` };
          const own = yield* connectMcpApps(at(first.slug), bearer);
          expect((yield* own.listTools).tools.map((tool) => tool.name)).toEqual(["list_inbox"]);

          const another = yield* probeMcp(at(second.slug), bearer);
          expect(another.status).toBe(401);
          expect(another.headers["www-authenticate"]).toBe(
            `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/apps/${second.slug}", scope="mcp offline_access"`,
          );
          const executor = yield* probeMcp(`${origin}/mcp`, bearer);
          expect(executor.status).toBe(403);
          expect(executor.text).toContain(
            `own MCP server at /mcp/apps/${first.slug}, not for Executor`,
          );

          const metadata = yield* api.request(
            yield* api.session(),
            "GET",
            `/.well-known/oauth-protected-resource/mcp/apps/${first.slug}`,
          );
          expect(metadata.status).toBe(200);
          expect((yield* body(Schema.Struct({ resource: Schema.String }), metadata)).resource).toBe(
            at(first.slug),
          );

          const narrow = (tools: unknown) =>
            api
              .request(owner, "POST", "/api/auth/mcp/grants/narrow", {
                id: grant.grantId,
                policy: { kind: "tools", apps: [{ app: first.id, tools }], approval: "client" },
              })
              .pipe(Effect.map((response) => response.status));
          expect(yield* narrow({ kind: "all" })).toBe(200);
          const whole = yield* connectMcpApps(at(first.slug), bearer);
          expect((yield* whole.listTools).tools.map((tool) => tool.name)).toEqual(["list_inbox"]);
          expect(yield* narrow({ kind: "selected", names: ["list_inbox"] })).toBe(200);
          const narrowed = yield* probeMcp(at(first.slug), bearer);
          expect(narrowed.status).toBe(403);
          expect(yield* refusalOf(narrowed.text)).toBe("GrantNarrowed");

          const issued = yield* api.request(owner, "POST", "/api/auth/api-key/create", {
            name: "Pass-through organization key",
          });
          expect(issued.status, JSON.stringify(issued.body)).toBe(200);
          const key = yield* body(Key, issued);
          yield* Effect.addFinalizer(() =>
            api
              .request(owner, "POST", "/api/auth/api-key/delete", { keyId: key.id })
              .pipe(Effect.ignore),
          );
          const ownerKey = { authorization: `Bearer ${Redacted.value(key.key)}` };
          const elsewhere = `no-such-organization-${randomUUID().slice(0, 8)}`;
          const byPath = yield* probeMcp(
            `${origin}/org/${elsewhere}/mcp/apps/${first.slug}`,
            ownerKey,
          );
          expect(byPath.status).toBe(403);
          const byHeader = yield* probeMcp(at(first.slug), {
            ...ownerKey,
            "x-executor-organization": elsewhere,
          });
          expect(byHeader.status).toBe(403);
          const mismatched = yield* probeMcp(
            `${origin}/org/${actors.organization.slug}/mcp/apps/${first.slug}`,
            { ...ownerKey, "x-executor-organization": elsewhere },
          );
          expect(mismatched.status).toBe(403);
        }).pipe(Effect.provide(Layer.mergeAll(McpOAuth.layer, McpClient.layer))),
      ),
    );
  },
);
