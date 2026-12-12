import { CatalogEntry, type Catalog } from "@executor-js/catalog/contracts";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import {
  localBrowserCatalogEntry,
  withLocalBrowserCatalog,
} from "../src/implementation/browser-app.ts";
import {
  authenticateLocalBrowserApi,
  localBrowserApiPrincipal,
  localBrowserOAuthAllowed,
  localBrowserPageHostAllowed,
  localBrowserPagePrincipal,
} from "../src/implementation/browser-auth.ts";
import declarations from "./browser-channel.verifies.ts";

tests(declarations, {
  "api-bearer": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(localBrowserApiPrincipal(true, false, true).principal).toBeNull();
        expect(localBrowserApiPrincipal(true, true, false).principal).toEqual({ userId: "local" });
        expect(localBrowserApiPrincipal(false, false, true).principal).toEqual({ userId: "local" });
        expect(localBrowserApiPrincipal(false, false, false).principal).toBeNull();

        const badBearerWithGoodKey = yield* authenticateLocalBrowserApi(
          new Request("http://127.0.0.1:4312/api/browser-bridge/sessions", {
            headers: { authorization: "Bearer wrong", "x-api-key": "good-key" },
          }),
          {
            matchBearer: (value) => value === "Bearer good-key",
            matchHeaderKey: (value) => value === "good-key",
            authenticateOAuth: () => Effect.fail({ _tag: "LocalMcpUnauthorized" as const }),
          },
        );
        expect(badBearerWithGoodKey.principal).toBeNull();

        const headerKeyOnly = yield* authenticateLocalBrowserApi(
          new Request("http://127.0.0.1:4312/api/browser-bridge/sessions", {
            headers: { "x-api-key": "good-key" },
          }),
          {
            matchBearer: () => false,
            matchHeaderKey: (value) => value === "good-key",
            authenticateOAuth: () => Effect.fail({ _tag: "LocalMcpUnauthorized" as const }),
          },
        );
        expect(headerKeyOnly.principal).toEqual({ userId: "local" });
      }),
    { runs: 1 },
  ),
  "oauth-consent": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(localBrowserOAuthAllowed({ kind: "all" })).toBe(true);
        expect(localBrowserOAuthAllowed({ kind: "tools", apps: [], approval: "client" })).toBe(
          false,
        );

        const grantId = Schema.decodeUnknownSync(
          Schema.NonEmptyString.pipe(Schema.brand("McpGrantId")),
        )("grant_1");
        const fullGrant = yield* authenticateLocalBrowserApi(
          new Request("http://127.0.0.1:4312/api/browser-bridge/sessions", {
            headers: { authorization: "Bearer oauth-full" },
          }),
          {
            matchBearer: () => false,
            matchHeaderKey: () => false,
            authenticateOAuth: () =>
              Effect.succeed({
                grant: {
                  id: grantId,
                  policy: { kind: "all" as const },
                  target: { kind: "mcp" as const, mode: "model" as const },
                },
              }),
          },
        );
        expect(fullGrant.principal).toEqual({ userId: "local" });

        const limitedGrant = yield* authenticateLocalBrowserApi(
          new Request("http://127.0.0.1:4312/api/browser-bridge/sessions", {
            headers: { authorization: "Bearer oauth-limited" },
          }),
          {
            matchBearer: () => false,
            matchHeaderKey: () => false,
            authenticateOAuth: () =>
              Effect.succeed({
                grant: {
                  id: grantId,
                  policy: { kind: "tools" as const, apps: [], approval: "client" as const },
                  target: { kind: "mcp" as const, mode: "model" as const },
                },
              }),
          },
        );
        expect(limitedGrant.principal).toBeNull();
        expect(limitedGrant.refusal?.status).toBe(403);
        expect(limitedGrant.refusal?.code).toBe("limited_grant");

        const unavailableAuth = yield* authenticateLocalBrowserApi(
          new Request("http://127.0.0.1:4312/api/browser-bridge/sessions", {
            headers: { authorization: "Bearer oauth-down" },
          }),
          {
            matchBearer: () => false,
            matchHeaderKey: () => false,
            authenticateOAuth: () => Effect.fail({ _tag: "LocalMcpAuthUnavailable" as const }),
          },
        );
        expect(unavailableAuth.principal).toBeNull();
        expect(unavailableAuth.unavailable).toBe(true);
      }),
    { runs: 1 },
  ),
  "page-cookie": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(localBrowserPageHostAllowed("evil.example", 4312)).toBe(false);
        expect(localBrowserPageHostAllowed("127.0.0.1:4312", 4312)).toBe(true);
        expect(
          localBrowserPageHostAllowed("browser.example", 4312, "https://browser.example"),
        ).toBe(true);
        expect(localBrowserPagePrincipal(true, false).principal).toBeNull();
        expect(localBrowserPagePrincipal(false, true).principal).toBeNull();
        expect(localBrowserPagePrincipal(true, true).principal).toEqual({ userId: "local" });

        const origin = "http://127.0.0.1:4312";
        const expectedEntry = localBrowserCatalogEntry(origin);
        const other = CatalogEntry.make({
          id: "other",
          package: "other",
          name: "Other",
          description: "Other",
          auth: [],
          icons: [],
        });
        let delegated: string | null = null;
        const base: Catalog = {
          list: Effect.succeed({ apps: [other], feed: { status: "listed" as const } }),
          custom: () => Effect.succeed({ files: [{ path: "index.ts", content: "" }] }),
          prepare: (input) => {
            delegated = input.entry;
            return Effect.succeed({ files: [{ path: "index.ts", content: "" }] });
          },
        };
        const catalog = withLocalBrowserCatalog(base, origin);
        const listing = yield* catalog.list;
        expect(listing.apps.map((item) => item.package)).toEqual(["executor-browser", "other"]);
        const prepared = yield* catalog.prepare({ entry: expectedEntry.id });
        expect(prepared.origin?.name).toBe("executor-browser");
        const indexFile = prepared.files.find((file) => file.path === "index.ts");
        expect(indexFile && "content" in indexFile ? indexFile.content : "").toContain(
          "timeoutMs: 180000",
        );
        const skillFile = prepared.files.find(
          (file) => file.path === "skills/browser-control/SKILL.md",
        );
        const skillContent = skillFile && "content" in skillFile ? skillFile.content : "";
        expect(skillContent).toMatch(/^---\nname: browser-control\ndescription: .+\n---\n/m);
        expect(skillContent).toContain("snapshot");
        expect(skillContent).toContain("execute");
        expect(skillContent).toContain("CONTROL_SESSION_REQUIRED");
        expect(skillContent).toContain("ADVANCED_MODE_DISABLED");
        expect(skillContent).not.toMatch(/[\u2013\u2014]/);
        yield* catalog.prepare({ entry: "other" });
        expect(delegated).toBe("other");
      }),
    { runs: 1 },
  ),
});
