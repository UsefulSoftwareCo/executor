import { CatalogEntry, type Catalog } from "@executor-js/catalog/contracts";
import { apiBearerAccess, mcpBearerAccess } from "@executor-js/hosted-server";
import { HostedCatalog } from "@executor-js/hosted-server/catalog";
import { property, tests } from "@executor-js/lab";
import { fullAuthority } from "@executor-js/authorization";
import { Principal, SessionAuthentication } from "@executor-js/hosted-server/auth";
import {
  OrganizationForbidden,
  OrganizationId,
  OrganizationMemberId,
} from "@executor-js/hosted-server/organization";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { expect } from "vitest";
import {
  browserChannelAuth,
  dashboardBrowserPrincipal,
  presentedBearerSettlesThePage,
} from "../src/implementation/browser-channel.ts";
import {
  browserAppSource,
  browserCatalogEntry,
  withBrowserCatalog,
} from "../src/implementation/browser-app.ts";
import declarations from "./browser-channel.verifies.ts";

const access = { organization: "org-1" };

const viewer = Schema.decodeUnknownSync(Principal)({
  userId: "user-1",
  sessionId: "sess-1",
  name: "Test User",
});
const orgOneId = Schema.decodeUnknownSync(OrganizationId)("org_1");
const orgTwoId = Schema.decodeUnknownSync(OrganizationId)("org_2");
const memberId = Schema.decodeUnknownSync(OrganizationMemberId)("mem_1");

const mockSessionAuth = Layer.succeed(SessionAuthentication, {
  origin: "https://executor.example",
  resourceOrigins: {
    api: ["https://executor.example"],
    mcp: ["https://executor.example"],
  },
  current: () => Effect.succeed(viewer),
  organization: (reference) => {
    if (reference === "acme") return Effect.succeed({ id: orgOneId, slug: "acme" });
    if (reference === "other") return Effect.succeed({ id: orgTwoId, slug: "other" });
    return Effect.fail(new OrganizationForbidden({}));
  },
  organizationSlug: (_headers, organization) =>
    organization === orgOneId ? Effect.succeed("acme") : Effect.fail(new OrganizationForbidden({})),
  membership: (_principal, organization) =>
    organization === orgOneId
      ? Effect.succeed({ role: "owner" as const, memberId })
      : Effect.fail(new OrganizationForbidden({})),
  removeOrganization: () => Effect.succeed({ logo: null }),
  removeUser: () => Effect.void,
});

tests(declarations, {
  "full-consent": property(
    {},
    () =>
      Effect.sync(() => {
        const auth = browserChannelAuth({ userId: "user-1", access, policy: fullAuthority });
        expect(auth.limited).toBe(false);
        expect(auth.refusal).toBeUndefined();
        expect(auth.principal).toEqual({ userId: "user-1", organizationId: "org-1" });
      }),
    { runs: 1 },
  ),
  "limited-grant": property(
    {},
    () =>
      Effect.sync(() => {
        const actions = browserChannelAuth({
          userId: "user-1",
          access,
          policy: { actions: { kind: "selected", names: ["read"] }, tools: { kind: "all" } },
        });
        const tools = browserChannelAuth({
          userId: "user-1",
          access,
          policy: { actions: { kind: "all" }, tools: { kind: "tools", apps: [] } },
        });
        expect(actions.principal).toBeNull();
        expect(actions.limited).toBe(true);
        expect(actions.refusal?.status).toBe(403);
        expect(actions.refusal?.code).toBe("limited_grant");
        expect(tools.principal).toBeNull();
        expect(tools.limited).toBe(true);
        expect(tools.refusal?.status).toBe(403);
        expect(tools.refusal?.code).toBe("limited_grant");
      }),
    { runs: 1 },
  ),
  "page-bearer": property(
    {},
    () =>
      Effect.sync(() => {
        expect(presentedBearerSettlesThePage({ principal: null, limited: true })).toBe(true);
        expect(
          presentedBearerSettlesThePage({ principal: { userId: "user-1" }, limited: false }),
        ).toBe(true);
        expect(presentedBearerSettlesThePage({ principal: null, limited: false })).toBe(false);
      }),
    { runs: 1 },
  ),
  "org-membership": property(
    {},
    () =>
      Effect.gen(function* () {
        const member = yield* dashboardBrowserPrincipal(
          new Request("https://executor.example/browsers/sessions?organization=acme"),
          viewer,
        ).pipe(Effect.provide(mockSessionAuth));
        expect(member.principal).toEqual({ userId: "user-1", organizationId: "org_1" });

        const outsider = yield* dashboardBrowserPrincipal(
          new Request("https://executor.example/browsers/sessions?organization=other"),
          viewer,
        ).pipe(Effect.provide(mockSessionAuth));
        expect(outsider.principal).toBeNull();
        expect(outsider.refusal?.status).toBe(403);
        expect(outsider.refusal?.code).toBe("forbidden");

        const missingOrg = yield* dashboardBrowserPrincipal(
          new Request("https://executor.example/browsers/sessions"),
          viewer,
        ).pipe(Effect.provide(mockSessionAuth));
        expect(missingOrg.principal).toBeNull();
        expect(missingOrg.refusal?.status).toBe(403);

        const disconnectMember = yield* dashboardBrowserPrincipal(
          new Request("https://executor.example/browsers/sessions/bbs_1?organization=acme", {
            method: "DELETE",
          }),
          viewer,
        ).pipe(Effect.provide(mockSessionAuth));
        expect(disconnectMember.principal).toEqual({ userId: "user-1", organizationId: "org_1" });

        const disconnectOutsider = yield* dashboardBrowserPrincipal(
          new Request("https://executor.example/browsers/sessions/bbs_1?organization=other", {
            method: "DELETE",
          }),
          viewer,
        ).pipe(Effect.provide(mockSessionAuth));
        expect(disconnectOutsider.principal).toBeNull();
        expect(disconnectOutsider.refusal?.status).toBe(403);
      }),
    { runs: 1 },
  ),
  "catalog-app": property(
    {},
    () =>
      Effect.gen(function* () {
        const origin = "https://executor.example:8445";
        const entry = browserCatalogEntry(origin);
        expect(entry.id).toBe(`${origin}/api/browser-bridge/mcp`);
        expect(entry.package).toBe("executor-browser");
        expect(entry.auth.map((item) => item.method)).toEqual(["oauth", "apiKey"]);

        const prepared = yield* browserAppSource(origin);
        expect(prepared.origin?.name).toBe("executor-browser");
        const byPath = new Map(
          prepared.files
            .filter(
              (file): file is { readonly path: string; readonly content: string } =>
                "content" in file,
            )
            .map((file) => [file.path, file.content]),
        );
        expect(byPath.get("index.ts")).toContain("mcpRouter");
        expect(byPath.get("index.ts")).toContain("timeoutMs: 180000");
        expect(byPath.get("provider.ts")).toContain("mcpHealth");
        expect(byPath.get("provider.ts")).toContain("X-Executor-Organization");
        expect(byPath.get("provider.ts")).toContain(`${origin}/api`);
        const skillContent = byPath.get("skills/browser-control/SKILL.md") ?? "";
        expect(skillContent).toMatch(/^---\nname: browser-control\ndescription: .+\n---\n/m);
        expect(skillContent).toContain("snapshot");
        expect(skillContent).toContain("execute");
        expect(skillContent).toContain("CONTROL_SESSION_REQUIRED");
        expect(skillContent).toContain("ADVANCED_MODE_DISABLED");
        expect(skillContent).not.toMatch(/[\u2013\u2014]/);

        const otherEntry = CatalogEntry.make({
          id: "github",
          package: "github",
          name: "GitHub",
          description: "GitHub",
          auth: [],
          icons: [],
        });
        let innerPrepared: string | null = null;
        const innerCatalog: Catalog = {
          list: Effect.succeed({ apps: [otherEntry], feed: { status: "listed" as const } }),
          custom: () => Effect.succeed({ files: [{ path: "index.ts", content: "" }] }),
          prepare: (input) => {
            innerPrepared = input.entry;
            return Effect.succeed({ files: [{ path: "index.ts", content: "" }] });
          },
        };
        const decoratedLayer = withBrowserCatalog(origin).pipe(
          Layer.provide(Layer.succeed(HostedCatalog, innerCatalog)),
        );
        const decorated = yield* Effect.gen(function* () {
          const catalog = yield* HostedCatalog;
          const listing = yield* catalog.list;
          const browserPrepared = yield* catalog.prepare({ entry: entry.id });
          yield* catalog.prepare({ entry: "github" });
          return { listing, browserPrepared };
        }).pipe(Effect.provide(decoratedLayer));

        expect(decorated.listing.apps.map((item) => item.package)).toEqual([
          "executor-browser",
          "github",
        ]);
        expect(decorated.browserPrepared.origin?.name).toBe("executor-browser");
        expect(innerPrepared).toBe("github");
      }),
    { runs: 1 },
  ),
  "browser-mcp-key-scope": property(
    {},
    () =>
      Effect.gen(function* () {
        const fakeRow = {
          id: "key_browser_mcp_1",
          name: null as string | null,
          userId: "user-1",
          metadata: JSON.stringify({ organization: orgOneId, browserMcp: true }),
          expiresAt: null,
          usable: true,
          expired: false,
          unrecorded: false,
          userExists: true,
          userName: "Test User",
          userEmail: "test@executor.example",
          memberships: JSON.stringify([
            {
              id: memberId,
              organization: orgOneId,
              role: "owner",
              slug: "acme",
              removed: false,
            },
          ]),
          urlOrganizations: "[]",
          headerOrganizations: "[]",
        };
        const fakeSql = Object.assign(
          (() => Effect.succeed([fakeRow])) as unknown as SqlClient.SqlClient,
          {},
        );
        const origins = {
          origin: "https://executor.example",
          issuer: "https://executor.example/api/auth",
          resourceOrigins: {
            api: ["https://executor.example"] as const,
            mcp: ["https://executor.example"] as const,
          },
        };
        const headers = new Headers({ authorization: "Bearer exp_browser_mcp_scoped_key" });

        const generalApi = yield* Effect.exit(
          apiBearerAccess(origins, { headers }).pipe(
            Effect.provideService(SqlClient.SqlClient, fakeSql),
          ),
        );
        expect(generalApi._tag).toBe("Failure");

        const generalMcp = yield* Effect.exit(
          mcpBearerAccess(origins, { headers }).pipe(
            Effect.provideService(SqlClient.SqlClient, fakeSql),
          ),
        );
        expect(generalMcp._tag).toBe("Failure");

        const browserMcp = yield* apiBearerAccess(origins, {
          headers,
          browserMcp: true,
        }).pipe(Effect.provideService(SqlClient.SqlClient, fakeSql));
        expect(browserMcp.userId).toBe("user-1");
        expect(browserMcp.access.organization).toBe(orgOneId);

        const legacyRow = {
          ...fakeRow,
          id: "key_browser_legacy_1",
          name: "Executor Browser (created automatically)",
          metadata: JSON.stringify({ organization: orgOneId }),
        };
        const legacySql = Object.assign(
          (() => Effect.succeed([legacyRow])) as unknown as SqlClient.SqlClient,
          {},
        );
        const legacyGeneralApi = yield* Effect.exit(
          apiBearerAccess(origins, { headers }).pipe(
            Effect.provideService(SqlClient.SqlClient, legacySql),
          ),
        );
        expect(legacyGeneralApi._tag).toBe("Failure");
        const legacyGeneralMcp = yield* Effect.exit(
          mcpBearerAccess(origins, { headers }).pipe(
            Effect.provideService(SqlClient.SqlClient, legacySql),
          ),
        );
        expect(legacyGeneralMcp._tag).toBe("Failure");
        const legacyBrowserMcp = yield* apiBearerAccess(origins, {
          headers,
          browserMcp: true,
        }).pipe(Effect.provideService(SqlClient.SqlClient, legacySql));
        expect(legacyBrowserMcp.userId).toBe("user-1");
      }),
    { runs: 1 },
  ),
});
