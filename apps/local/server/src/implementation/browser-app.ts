import * as fs from "node:fs";
import * as path from "node:path";
import { generateMcpSource } from "@executor-js/app-templates";
import { BROWSER_SKILL_FILE } from "@executor-js/browser-bridge";
import { CatalogEntry, CatalogImportFailed, type Catalog } from "@executor-js/catalog/contracts";
import {
  AppId,
  sourceFilesEqual,
  type App,
  type AppCopyOrigin,
  type Executor,
  type OwnerId,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { Effect, Option, Redacted, Schema, Semaphore } from "effect";
import type { SqlClient } from "effect/sql";
import type { ServerConfig } from "../contracts/config.ts";
import { linkAccount, linkedAccounts } from "./app-accounts.ts";

export const localBrowserCatalogPackage = "executor-browser";
const LOCAL_BROWSER_ACCOUNT_LABEL = "Local Executor Browser";
const localBrowserProvisionLock = Semaphore.makeUnsafe(1);

const LocalBrowserMarker = Schema.Struct({
  installed: Schema.Literal(true),
  appId: AppId,
});

const markerFilePath = (config: ServerConfig) =>
  path.resolve(config.directory, "browser-app-installed");

type LocalMarkerState =
  | { readonly kind: "none" }
  | { readonly kind: "legacy" }
  | { readonly kind: "recorded"; readonly appId: AppId };

const readLocalBrowserMarker = (config: ServerConfig): LocalMarkerState => {
  const filePath = markerFilePath(config);
  if (!fs.existsSync(filePath)) return { kind: "none" };
  try {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    const parsed: unknown = JSON.parse(raw);
    const decoded = Schema.decodeUnknownOption(LocalBrowserMarker)(parsed);
    if (Option.isSome(decoded)) {
      return { kind: "recorded", appId: decoded.value.appId };
    }
    return { kind: "legacy" };
  } catch {
    return { kind: "legacy" };
  }
};

export const recordLocalBrowserAppInstalled = (
  config: ServerConfig,
  appId: AppId,
): Effect.Effect<void> =>
  Effect.try({
    try: () => {
      const filePath = markerFilePath(config);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ installed: true, appId }), {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(tmp, filePath);
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Failed to write local Executor Browser install marker", error),
    ),
  );

export const localBrowserCatalogEntry = (origin: string) =>
  CatalogEntry.make({
    id: `${origin}/api/browser-bridge/mcp`,
    package: localBrowserCatalogPackage,
    name: "Executor Browser",
    description: "Control your connected Chrome browser tabs through Executor Browser.",
    auth: [{ method: "apiKey", kind: "secrets", label: "Local Executor API key" }],
    icons: [{ src: "/favicon.png", mimeType: "image/png" }],
  });

export const localBrowserCopyOrigin = (origin: string): AppCopyOrigin => ({
  reference: localBrowserCatalogEntry(origin).id,
  name: localBrowserCatalogPackage,
  commit: null,
});

const LOCAL_BROWSER_MCP_TIMEOUT_MS = 180_000;

export const localBrowserAppSource = (origin: string) =>
  generateMcpSource("Executor Browser", `${origin}/api/browser-bridge/mcp`, {
    kind: "methods",
    methods: {
      apiKey: {
        kind: "secrets",
        label: "Local Executor API key",
        fields: ["token"],
        placements: [
          { carrier: "header", name: "Authorization", field: "token", prefix: "Bearer " },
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
                `mcpRouter({ url: request.url, account, cache, headers: request.headers, signal, timeoutMs: ${LOCAL_BROWSER_MCP_TIMEOUT_MS} })`,
              ),
            }
          : file;
      return {
        files: [patch(first), ...rest.map(patch), BROWSER_SKILL_FILE] as const,
        origin: localBrowserCopyOrigin(origin),
      };
    }),
    Effect.mapError((error) => new CatalogImportFailed({ code: error.code, reason: error.reason })),
  );

export const withLocalBrowserCatalog = (base: Catalog, origin: string): Catalog => {
  const entry = localBrowserCatalogEntry(origin);
  return {
    list: base.list.pipe(
      Effect.map((listing) => {
        const without = listing.apps.filter(
          (item) => item.id !== entry.id && item.package !== entry.package,
        );
        return { ...listing, apps: [entry, ...without] };
      }),
    ),
    custom: base.custom,
    prepare: (input) =>
      input.entry === entry.id ? localBrowserAppSource(origin) : base.prepare(input),
  };
};

const verifyLocalExpectedSource = (
  executor: Executor,
  owner: OwnerId,
  appId: AppId,
  expectedFiles: SourceFiles,
): Effect.Effect<boolean> =>
  executor.apps.source({ owner, app: appId }).pipe(
    Effect.map((installedSource) => sourceFilesEqual(installedSource.files, expectedFiles)),
    Effect.catch(() => Effect.succeed(false)),
  );

const linkLocalBrowserAccountUnlocked = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  config: ServerConfig,
  owner: OwnerId,
  app: App,
  expectedFiles?: SourceFiles,
) =>
  Effect.gen(function* () {
    const requirement = app.requirements.accounts.service;
    if (requirement === undefined) return false;
    if (
      expectedFiles !== undefined &&
      !(yield* verifyLocalExpectedSource(executor, owner, app.id, expectedFiles))
    ) {
      return false;
    }

    const fields = { token: Redacted.value(config.apiKey) };
    const existingLinks = yield* linkedAccounts(sql, executor, app);
    const currentLinked = existingLinks.find(
      (account) => account.provider === requirement.provider,
    );
    if (currentLinked !== undefined) {
      if (currentLinked.label === LOCAL_BROWSER_ACCOUNT_LABEL) {
        yield* executor.managedAccounts.replaceCredentials({
          owner,
          account: currentLinked.id,
          fields: Redacted.make(fields),
        });
      }
      return true;
    }

    const providerAccounts = (yield* executor.accounts.list({ owner })).filter(
      (account) => account.provider === requirement.provider,
    );
    const existing =
      providerAccounts.find((account) => account.label === LOCAL_BROWSER_ACCOUNT_LABEL) ??
      providerAccounts[0];

    const account =
      existing !== undefined
        ? existing
        : yield* executor.managedAccounts.add({
            owner,
            provider: requirement.provider,
            method: "apiKey",
            label: LOCAL_BROWSER_ACCOUNT_LABEL,
            fields: Redacted.make(fields),
          });
    if (existing !== undefined && existing.label === LOCAL_BROWSER_ACCOUNT_LABEL) {
      yield* executor.managedAccounts.replaceCredentials({
        owner,
        account: existing.id,
        fields: Redacted.make(fields),
      });
    }
    yield* linkAccount(sql, executor, {
      app: app.id,
      scope: "user",
      requirement: "service",
      account: account.id,
    });
    return true;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Auto-linking local Executor Browser account failed", error).pipe(
        Effect.as(false),
      ),
    ),
  );

export const linkLocalBrowserAccount = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  config: ServerConfig,
  owner: OwnerId,
  app: App,
  options?: { readonly origin?: string; readonly recordInstalled?: boolean },
) =>
  localBrowserProvisionLock.withPermits(1)(
    Effect.gen(function* () {
      const expectedFiles =
        options?.origin !== undefined
          ? (yield* localBrowserAppSource(options.origin)).files
          : undefined;
      if (
        expectedFiles !== undefined &&
        !(yield* verifyLocalExpectedSource(executor, owner, app.id, expectedFiles))
      ) {
        return false;
      }
      if (options?.recordInstalled) {
        yield* recordLocalBrowserAppInstalled(config, app.id);
      }
      return yield* linkLocalBrowserAccountUnlocked(executor, sql, config, owner, app);
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Auto-linking local Executor Browser account failed", error).pipe(
          Effect.as(false),
        ),
      ),
    ),
  );

export const ensureLocalBrowserAppInstalledAndLinked = (
  executor: Executor,
  sql: SqlClient.SqlClient,
  config: ServerConfig,
  owner: OwnerId,
  origin: string,
) =>
  localBrowserProvisionLock.withPermits(1)(
    Effect.gen(function* () {
      const prepared = yield* localBrowserAppSource(origin);
      const marker = readLocalBrowserMarker(config);
      let app: App | undefined;
      if (marker.kind === "recorded") {
        app = yield* executor.apps
          .get({ owner, app: marker.appId })
          .pipe(Effect.catchTag("AppNotFound", () => Effect.succeed(undefined)));
      } else if (marker.kind === "legacy") {
        return false;
      } else {
        app = yield* executor.apps
          .copy({
            from: { files: prepared.files, origin: prepared.origin, activation: "deploy" },
            owner,
            name: "Executor Browser",
          })
          .pipe(
            Effect.catchTags({
              AppNameTaken: () => Effect.succeed(undefined),
              AppSlugTaken: () => Effect.succeed(undefined),
            }),
          );
        if (app !== undefined) {
          yield* recordLocalBrowserAppInstalled(config, app.id);
        }
      }
      if (app === undefined) return false;
      return yield* linkLocalBrowserAccountUnlocked(
        executor,
        sql,
        config,
        owner,
        app,
        prepared.files,
      );
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Auto-provisioning local Executor Browser app failed", error).pipe(
          Effect.as(false),
        ),
      ),
    ),
  );
