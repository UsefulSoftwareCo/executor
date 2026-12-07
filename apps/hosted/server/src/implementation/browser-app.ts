import { generateMcpSource } from "@executor-js/app-templates";
import { BROWSER_SKILL_FILE } from "@executor-js/browser-bridge";
import { CatalogEntry, CatalogImportFailed, type Catalog } from "@executor-js/catalog/contracts";
import { sourceFilesEqual, type AppCopyOrigin, type Executor } from "@executor-js/sdk/core";
import { Effect, Layer } from "effect";
import type { SqlClient } from "effect/sql";
import { HostedCatalog } from "../contracts/catalog.ts";
import { autoLinkBrowserAppAccount, recordBrowserAppInstalled } from "./browser-account.ts";

export const browserCatalogPackage = "executor-browser";

export const browserCatalogEntry = (mcpOrigin: string) =>
  CatalogEntry.make({
    id: `${mcpOrigin}/api/browser-bridge/mcp`,
    package: browserCatalogPackage,
    name: "Executor Browser",
    description: "Control your connected Chrome browser tabs through Executor Browser.",
    auth: [
      { method: "oauth", kind: "oauth2" },
      { method: "apiKey", kind: "secrets", label: "Executor API key" },
    ],
    icons: [{ src: "/favicon.png", mimeType: "image/png" }],
  });

export const browserCopyOrigin = (mcpOrigin: string): AppCopyOrigin => ({
  reference: browserCatalogEntry(mcpOrigin).id,
  name: browserCatalogPackage,
  commit: null,
});

const BROWSER_MCP_TIMEOUT_MS = 180_000;

export const browserAppSource = (mcpOrigin: string, apiOrigin: string = mcpOrigin) =>
  generateMcpSource("Executor Browser", `${mcpOrigin}/api/browser-bridge/mcp`, {
    kind: "methods",
    methods: {
      oauth: {
        kind: "oauth",
        oauth: { discover: `${apiOrigin}/api` },
        header: "Authorization",
        prefix: "Bearer ",
      },
      apiKey: {
        kind: "secrets",
        label: "Executor API key",
        fields: ["token", "organization"],
        placements: [
          { carrier: "header", name: "Authorization", field: "token", prefix: "Bearer " },
          { carrier: "header", name: "X-Executor-Organization", field: "organization" },
        ],
      },
    },
  }).pipe(
    Effect.map(({ files }) => {
      const [first, ...rest] = files;
      const patch = (file: (typeof files)[number]): (typeof files)[number] =>
        file.path === "index.ts" && "content" in file && !("encoding" in file)
          ? {
              ...file,
              content: file.content.replace(
                "mcpRouter({ url: request.url, account, cache, headers: request.headers, signal })",
                `mcpRouter({ url: request.url, account, cache, headers: request.headers, signal, timeoutMs: ${BROWSER_MCP_TIMEOUT_MS} })`,
              ),
            }
          : file;
      return {
        files: [patch(first), ...rest.map(patch), BROWSER_SKILL_FILE] as const,
        origin: browserCopyOrigin(mcpOrigin),
      };
    }),
    Effect.mapError((error) => new CatalogImportFailed({ code: error.code, reason: error.reason })),
  );

export const withBrowserCatalog = (
  mcpOrigin: string,
  apiOrigin: string = mcpOrigin,
): Layer.Layer<HostedCatalog, never, HostedCatalog> =>
  Layer.effect(
    HostedCatalog,
    Effect.gen(function* () {
      const base = yield* HostedCatalog;
      const entry = browserCatalogEntry(mcpOrigin);
      const decorated: Catalog = {
        list: base.list.pipe(
          Effect.map((listing) => {
            const without = listing.apps.filter(
              (item) => item.id !== entry.id && item.package !== entry.package,
            );
            const executorIndex = without.findIndex((item) => item.package === "executor");
            const apps =
              executorIndex >= 0
                ? [
                    ...without.slice(0, executorIndex + 1),
                    entry,
                    ...without.slice(executorIndex + 1),
                  ]
                : [entry, ...without];
            return { ...listing, apps };
          }),
        ),
        custom: base.custom,
        prepare: (input) =>
          input.entry === entry.id
            ? browserAppSource(mcpOrigin, apiOrigin).pipe(
                Effect.withSpan("catalog.generate", {
                  attributes: {
                    "catalog.stage": "generate",
                    "catalog.entry.id": entry.id,
                  },
                }),
              )
            : base.prepare(input),
      };
      return HostedCatalog.of(decorated);
    }),
  );

export const withBrowserAccountLink = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  mcpOrigin: string,
  apiOrigin: string = mcpOrigin,
  options?: { readonly requireVerifiedEmail?: boolean },
): Executor => {
  const expectedReference = browserCatalogEntry(mcpOrigin).id;
  return {
    ...executor,
    apps: {
      ...executor.apps,
      copy: (input) =>
        executor.apps.copy(input).pipe(
          Effect.tap((copied) => {
            if (
              !("files" in input.from) ||
              input.from.origin.name !== browserCatalogPackage ||
              input.from.origin.reference !== expectedReference ||
              copied.activeVersion === null
            ) {
              return Effect.void;
            }
            const copiedFiles = input.from.files;
            return browserAppSource(mcpOrigin, apiOrigin).pipe(
              Effect.flatMap((expected) =>
                sourceFilesEqual(copiedFiles, expected.files)
                  ? recordBrowserAppInstalled(executor, sql, input.owner, copied.id).pipe(
                      Effect.andThen(
                        autoLinkBrowserAppAccount(executor, sql, input.owner, copied, {
                          expectedFiles: expected.files,
                          ...(options?.requireVerifiedEmail !== undefined
                            ? { requireVerifiedEmail: options.requireVerifiedEmail }
                            : {}),
                        }),
                      ),
                    )
                  : Effect.void,
              ),
              Effect.catch((error) =>
                Effect.logWarning("Auto-linking Executor Browser account failed", error),
              ),
            );
          }),
        ),
    },
  };
};
