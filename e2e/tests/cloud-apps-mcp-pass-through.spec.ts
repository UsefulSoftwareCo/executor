import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Browser } from "../support/browser.ts";
import { reveal } from "../support/failure-text.ts";
import { McpClient } from "../support/mcp-client.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";
import { connectMcpApps, probeMcp } from "../support/mcp-apps-client.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Organization = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Key = Schema.Struct({ id: Schema.String, key: Schema.RedactedFromValue(Schema.String) });
const Refusal = Schema.Struct({ error: Schema.String, message: Schema.String });
const refusalOf = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(text).pipe(
    Effect.map((refusal) => refusal.error),
  );

layer(HostedLive, { excludeTestServices: true })("Cloud MCP pass-through", (it) => {
  it.effect(scenarios.cloudAppsMcpPassThroughOrganizations.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          browser = yield* Browser,
          oauth = yield* McpOAuth;
        const origin = (yield* Target).metadata.origin;
        const suffix = randomUUID().slice(0, 8);
        const files = (yield* readAppDirectory(
          "packages/apps-next/test-apps/mcp-apps-inbox",
        )).filter((file) => !file.path.startsWith("test/"));
        const deployed = yield* api.request(
          actors.owner,
          "POST",
          `/api/organizations/${actors.organization.id}/apps/deploy`,
          { name: `Pass-through ${suffix}`, files },
        );
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          api
            .request(
              actors.owner,
              "DELETE",
              `/api/organizations/${actors.organization.id}/apps/${app.id}`,
            )
            .pipe(Effect.ignore),
        );
        const at = (path: string) => `${origin}${path}/mcp/apps/${app.slug}`;

        const created = yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
          name: `Pass-through other ${suffix}`,
          slug: `pass-through-${suffix}`,
          keepCurrentActiveOrganization: true,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const other = yield* body(Organization, created);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.member, "DELETE", `/api/organizations/${other.id}`)
            .pipe(Effect.ignore),
        );

        const issued = yield* api.request(actors.owner, "POST", "/api/auth/api-key/create", {
          name: `Pass-through ${suffix}`,
          metadata: { organization: actors.organization.id },
        });
        expect(issued.status, JSON.stringify(issued.body)).toBe(200);
        const ownerKey = yield* body(Key, issued);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.owner, "POST", "/api/auth/api-key/delete", { keyId: ownerKey.id })
            .pipe(Effect.ignore),
        );
        const opened = yield* connectMcpApps(at(""), {
          authorization: `Bearer ${Redacted.value(ownerKey.key)}`,
        });
        expect((yield* opened.listTools).tools.map((tool) => tool.name)).toEqual(["list_inbox"]);

        const otherIssued = yield* api.request(actors.member, "POST", "/api/auth/api-key/create", {
          name: `Pass-through other ${suffix}`,
          metadata: { organization: other.id },
        });
        expect(otherIssued.status, JSON.stringify(otherIssued.body)).toBe(200);
        const otherKey = yield* body(Key, otherIssued);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.member, "POST", "/api/auth/api-key/delete", { keyId: otherKey.id })
            .pipe(Effect.ignore),
        );
        const fromOther = { authorization: `Bearer ${Redacted.value(otherKey.key)}` };
        const named = yield* probeMcp(at(""), {
          ...fromOther,
          "x-executor-organization": actors.organization.id,
        });
        expect(named.status).toBe(403);
        const byPath = yield* probeMcp(at(`/org/${actors.organization.slug}`), fromOther);
        expect(byPath.status).toBe(403);
        const inItsOwn = yield* probeMcp(at(""), fromOther);
        expect(inItsOwn.status).toBe(404);
        expect(yield* refusalOf(inItsOwn.text)).toBe("AppNotFound");

        yield* browser.login(actors.owner);
        const grant = yield* oauth.authorizeApp(app.slug);
        const bearer = { authorization: `Bearer ${reveal(grant.tokens).access_token}` };
        const own = yield* connectMcpApps(at(""), bearer);
        expect((yield* own.listTools).tools.map((tool) => tool.name)).toEqual(["list_inbox"]);
        const elsewhere = yield* probeMcp(at(`/org/${other.slug}`), bearer);
        expect(elsewhere.status).toBe(403);
        const elsewhereByHeader = yield* probeMcp(at(""), {
          ...bearer,
          "x-executor-organization": other.id,
        });
        expect(elsewhereByHeader.status).toBe(403);
      }).pipe(Effect.provide(Layer.mergeAll(McpOAuth.layer, McpClient.layer))),
    ),
  );
});
