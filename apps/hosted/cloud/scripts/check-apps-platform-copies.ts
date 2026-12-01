import { readFile, writeFile } from "node:fs/promises";

const directory = new URL("../src/", import.meta.url);
const pairs = [
  ["infrastructure/product-services.ts", "infrastructure/product-services.today.ts"],
  ["infrastructure/served-request.ts", "infrastructure/served-request.today.ts"],
  ["implementation/api.ts", "implementation/api.today.ts"],
] as const;

const edits = [
  [
    `  makeExecutorStorage,\n  refusingNewFormat,\n  type MarkdownReader,\n`,
    `  makeExecutorStorage,\n  type MarkdownReader,\n`,
  ],
  [
    `import { urlPolicyConfig, type HostEgress } from "@executor-js/utils/url-policy";\n`,
    `import { newFormatDeclared } from "@executor-js/apps-host/portable";\nimport { urlPolicyConfig, type HostEgress } from "@executor-js/utils/url-policy";\n`,
  ],
  [
    `          allowInsecureCallbacks: egress.policy.allowLoopbackHttp,\n        },\n      }).pipe(\n        Effect.map(refusingNewFormat),\n        Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),\n      );\n`,
    `          allowInsecureCallbacks: egress.policy.allowLoopbackHttp,\n          newFormatDeclared: newFormatDeclared(Context.get(services, SqlClient.SqlClient)),\n        },\n      }).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));\n`,
  ],
  [
    `      let closing = false;
`,
    `      let drainEnded = false;
`,
  ],
  [
    `        Effect.sync(() => {
          closing = true;
        }).pipe(
          Effect.andThen(
            served?.scope === scope
              ? served.bounded(drained, "background")
              : Effect.asVoid(Effect.timeoutOption(drained, backgroundWait)),
          ),
        ),
`,
    `        (served?.scope === scope
          ? served.bounded(drained, "background")
          : Effect.asVoid(Effect.timeoutOption(drained, backgroundWait))
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              drainEnded = true;
            }),
          ),
        ),
`,
  ],
  [
    `          closing
            ? Effect.succeed(false)
`,
    `          drainEnded
            ? Effect.currentSpan.pipe(
                Effect.option,
                Effect.flatMap((span) =>
                  Effect.logWarning(
                    "Background work was refused: this execution had already finished draining",
                    {
                      forkedFrom: Option.match(span, {
                        onNone: () => "no span",
                        onSome: (current) => current.name,
                      }),
                      trace: Option.match(span, {
                        onNone: () => "none",
                        onSome: (current) => current.traceId,
                      }),
                    },
                  ),
                ),
                Effect.as(false),
              )
`,
  ],
  [
    `import api from "../../.generated/executor-api-revision.json" with { type: "json" };\n`,
    `import api from "../../.generated/executor-api-revision-apps.json" with { type: "json" };\n`,
  ],
  [
    `import { isolateDeclarations } from "./isolate-memory.ts";\n`,
    `import { isolateDeclarations } from "./isolate-memory.ts";\nimport { CloudExecutorAccounts } from "./cloud-executor-accounts.ts";\n`,
  ],
  [
    `  const secrets = yield* cloudSecrets.pipe(Effect.orDie);\n`,
    `  const secrets = yield* cloudSecrets.pipe(Effect.orDie);\n  const newFormatAccountsFor = yield* CloudExecutorAccounts;\n`,
  ],
  [
    `        hooks: lifecycle.hooks,\n`,
    `        hooks:\n          newFormatAccountsFor === undefined\n            ? lifecycle.hooks\n            : {\n                ...lifecycle.hooks,\n                newFormatAccounts: yield* newFormatAccountsFor(\n                  Context.get(services, SqlClient.SqlClient),\n                  detached,\n                ),\n              },\n`,
  ],
  [
    `      const lifecycle = yield* hostedResourceLifecycle.pipe(Effect.provideContext(services));\n`,
    `      const lifecycle = yield* hostedResourceLifecycle.pipe(Effect.provideContext(services));\n      const execution = yield* Effect.context<never>();\n      const detached = (work: Effect.Effect<void>) => {\n        Effect.runForkWith(execution)(background(work));\n      };\n`,
  ],
] as const;

const contractEdits = [
  [
    `import { OpenApi } from "effect/http-api";\n`,
    `import { HttpApi, OpenApi } from "effect/http-api";\nimport { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";\nimport { RequireOrganization } from "@executor-js/hosted-server/organization";\n`,
  ],
  [
    `import { RequestRejection, withoutAnswers } from "@executor-js/sdk/core";\n`,
    `import { RequestRejection, withNewFormatDeployNote } from "@executor-js/sdk/core";\n`,
  ],
  [
    `  withoutAnswers(hostedApiDocument(ExecutorCloudApi, origin, cloudSessionCookiePrefix(origin)), [\n    "DeployLimitReached",\n    "NewFormatAppsOff",\n  ]);\n`,
    `  withNewFormatDeployNote(\n    hostedApiDocument(\n      ExecutorCloudApi.addHttpApi(\n        HttpApi.make("hosted-records")\n          .add(HostedRecordsApi.groups.appRuns.middleware(RequireOrganization))\n          .add(HostedRecordsApi.groups.appRecords.middleware(RequireOrganization))\n          .middleware(RequestRejection),\n      ),\n      origin,\n      cloudSessionCookiePrefix(origin),\n    ),\n  );\n`,
  ],
] as const;

const mainEdits = [
  [
    `import { frameworkDocumentation, registryRoutes, gitRoutes } from "@executor-js/app-management";\n`,
    `import {\n  frameworkDocumentation,\n  newFormatFrameworkDocumentation,\n  registryRoutes,\n  gitRoutes,\n} from "@executor-js/app-management";\n`,
  ],
  [
    `      Layer.provide(frameworkDocumentation(authoring)),\n`,
    `      Layer.provide(frameworkDocumentation(authoring)),\n      Layer.provide(\n        newFormatFrameworkDocumentation(\n          Effect.flatMap(authoring, (files) => {\n            const file = files.find((item) => item.path === "new-format-framework-reference.json");\n            return file === undefined\n              ? Effect.die(\n                  new Error("The new-format framework reference is missing from Authoring"),\n                )\n              : Effect.succeed(file.content);\n          }),\n        ),\n      ),\n`,
  ],
  [
    `import { cloudAuth } from "./infrastructure/auth.ts";\n`,
    `import { cloudAuth } from "./infrastructure/auth-apps.ts";\n`,
  ],
  [
    `      "repository-recovery": repositoryRecovery,\n`,
    `      "repository-recovery": withOverdueAccountEvents(repositoryRecovery, executor),\n`,
  ],
  [
    `import { servedRequest } from "./infrastructure/served-request.ts";\n`,
    `import { servedRequest } from "./infrastructure/served-request.ts";\nimport { appsHostAccountsRpc } from "./infrastructure/cloud-apps-capabilities.ts";\nimport { withMemberDeparture } from "./infrastructure/cloud-member-departure.ts";\nimport { withOverdueAccountEvents } from "./infrastructure/cloud-account-events-sweep.ts";\nimport { appsHostDashboardView, withAppsHostDashboardView } from "./implementation/api-apps.ts";\nimport { appsMcpPassThroughRoutes } from "./infrastructure/mcp-pass-through-routes.ts";\nimport { cloudAppsHostUi } from "./infrastructure/app-ui-apps-host.ts";\n`,
  ],
  [`      appDomains.status,\n`, `      appDomains.status,\n      cloudAppsHostUi,\n`],
  [
    `      HttpRouter.add("*", "/org/:organization/mcp", mcp.http),\n`,
    `      HttpRouter.add("*", "/org/:organization/mcp", mcp.http),\n      appsMcpPassThroughRoutes(executor),\n`,
  ],
  [
    `    return {\n      fetch: handle.pipe(\n`,
    `    return {\n      ...appsHostAccountsRpc(executor, memoMap),\n      fetch: handle.pipe(\n`,
  ],
  [
    `          ? HttpRouter.add("GET", route, appUi.signIn(dashboard(null))).pipe(\n`,
    `          ? HttpRouter.add(\n              "GET",\n              route,\n              withAppsHostDashboardView(appUi.signIn(dashboard(null))),\n            ).pipe(\n`,
  ],
  [
    `      Layer.provide(appUi.dashboard),\n`,
    `      Layer.provide(appUi.dashboard.pipe(Layer.provide(appsHostDashboardView))),\n`,
  ],
  [
    `      HttpRouter.add("*", "/api/auth/*", dispatchAfterWrites(auth.handler)),\n`,
    `      HttpRouter.add(\n        "*",\n        "/api/auth/*",\n        dispatchAfterWrites(withMemberDeparture(auth.handler, executor, memoMap)),\n      ),\n`,
  ],
  [
    `      HttpRouter.route("POST", dashboardBatchPath, apiRequest),\n`,
    `      HttpRouter.route("POST", dashboardBatchPath, apiRequest),\n      HttpRouter.route("*", "/dashboard/api/apps-host/*", dispatchAfterWrites(apiRequest)),\n      ...Object.values(HostedRecordsApi.groups).flatMap((group) =>\n        Object.values(group.endpoints).map((endpoint) =>\n          HttpRouter.route(endpoint.method, endpoint.path, dispatchAfterWrites(apiRequest)),\n        ),\n      ),\n      ...Object.values(HostedAppsHostApi.groups).flatMap((group) =>\n        Object.values(group.endpoints).map((endpoint) =>\n          HttpRouter.route(endpoint.method, endpoint.path, dispatchAfterWrites(apiRequest)),\n        ),\n      ),\n`,
  ],
  [
    `import { ExecutorCloudApi, executorCloudApiDocument } from "./contracts/api.ts";\n`,
    `import { ExecutorCloudApi, executorCloudApiDocument } from "./contracts/api.ts";\nimport { HostedRecordsApi } from "@executor-js/apps-host/contracts/records-api";\nimport { HostedAppsHostApi } from "@executor-js/hosted-server/apps-host";\n`,
  ],
] as const;

const authEdits = [
  [
    `import { resolveLegacyResource } from "../implementation/v1-legacy-mcp.ts";\n`,
    `import { resolveLegacyResource } from "../implementation/v1-legacy-mcp.ts";\nimport { appServedByAppHost } from "../implementation/app-oauth-resource.ts";\nimport { appGrant, bindAppGrant } from "@executor-js/apps-host/mcp-grants";\nimport { appGrantPlugin } from "@executor-js/mcp-auth/app-grants";\n`,
  ],
  [
    `          runCallback(withSql(resolveLegacyResource(settings.resourceOrigins, input))),\n`,
    `          runCallback(withSql(resolveLegacyResource(settings.resourceOrigins, input))),\n        appResource: (app, caller) => runCallback(withSql(appServedByAppHost(app, caller))),\n`,
  ],
  [
    `          observation.plugin,\n`,
    `          observation.plugin,\n          appGrantPlugin({\n            resourceOrigins: settings.resourceOrigins,\n            bindAppGrant: (input) =>\n              runCallback(\n                withSql(\n                  bindAppGrant({\n                    grant: input.grant,\n                    slug: input.app,\n                    owner: \`organization:\${input.organization}\`,\n                  }),\n                ),\n              ),\n            appGrant: (grant) => runCallback(withSql(appGrant(grant))),\n          }),\n`,
  ],
] as const;

const gitEdits = [
  [
    `  isPublicSourcePath,
`,
    `  appsMajorOfManifest,
  builtPageSourcePrefix,
  isNewFormatMajor,
  isServedAsIsPath,
`,
  ],
  [
    `        const code = entries.filter((entry) => !isPublicSourcePath(entry.path));
        const served = entries
          .filter((entry) => isPublicSourcePath(entry.path))
          .toSorted((a, b) => (a.path < b.path ? -1 : 1));
        if (!sourceFits(code.length, 0)) return yield* new SourceError({ reason: "limit" });
`,
    ``,
  ],
  [
    `        const codeBlobs = yield* read(
          code.map((entry) => entry.object),
          "bytes",
          sourceLimits.bytes,
        );
        const codeBytes = codeBlobs.reduce((sum, blob) => sum + blob.size, 0);
        if (!sourceFits(code.length, codeBytes) || codeBlobs.some((blob) => blob.bytes === null))
          return yield* new SourceError({ reason: "limit" });
        const sizes = yield* read(
          served.map((entry) => entry.object),
          "sizes",
          0,
        );
        if (
          !publicFits(
            served.length,
            sizes.reduce((sum, blob) => sum + blob.size, 0),
            Math.max(0, ...sizes.map((blob) => blob.size)),
          )
        )
          return yield* new SourceError({ reason: "limit" });
        let remaining = sourceLimits.bytes - codeBytes;
        const candidates: string[] = [];
        served.forEach((entry, index) => {
          const size = sizes[index]?.size ?? Number.POSITIVE_INFINITY;
          if (size > remaining) return;
          remaining -= size;
          candidates.push(entry.object);
        });
        const inline = new Map(
          (yield* read([...new Set(candidates)], "bytes", sourceLimits.bytes)).map((blob) => [
            blob.object,
            blob.bytes,
          ]),
        );
`,
    `        const classify = (newFormat: boolean) => {
          const servedAsIs = (path: string) => isServedAsIsPath(newFormat, path);
          return {
            code: entries.filter((entry) => !servedAsIs(entry.path)),
            served: entries
              .filter((entry) => servedAsIs(entry.path))
              .toSorted((a, b) => (a.path < b.path ? -1 : 1)),
          };
        };
        const gather = (newFormat: boolean) =>
          Effect.gen(function* () {
            const { code, served } = classify(newFormat);
            if (!sourceFits(code.length, 0)) return { fits: false as const, manifest: undefined };
            const codeBlobs = yield* read(
              code.map((entry) => entry.object),
              "bytes",
              sourceLimits.bytes,
            );
            const manifest =
              codeBlobs[code.findIndex((entry) => entry.path === "package.json")]?.bytes;
            const codeBytes = codeBlobs.reduce((sum, blob) => sum + blob.size, 0);
            if (
              !sourceFits(code.length, codeBytes) ||
              codeBlobs.some((blob) => blob.bytes === null)
            )
              return { fits: false as const, manifest };
            const sizes = yield* read(
              served.map((entry) => entry.object),
              "sizes",
              0,
            );
            if (
              !publicFits(
                served.length,
                sizes.reduce((sum, blob) => sum + blob.size, 0),
                Math.max(0, ...sizes.map((blob) => blob.size)),
              )
            )
              return { fits: false as const, manifest };
            let remaining = sourceLimits.bytes - codeBytes;
            const candidates: string[] = [];
            served.forEach((entry, index) => {
              const size = sizes[index]?.size ?? Number.POSITIVE_INFINITY;
              if (size > remaining) return;
              remaining -= size;
              candidates.push(entry.object);
            });
            const inline = new Map(
              (yield* read([...new Set(candidates)], "bytes", sourceLimits.bytes)).map((blob) => [
                blob.object,
                blob.bytes,
              ]),
            );
            const known = new Map<string, { size: number; bytes: Uint8Array | null | undefined }>();
            code.forEach((entry, index) =>
              known.set(entry.path, {
                size: codeBlobs[index]?.size ?? 0,
                bytes: codeBlobs[index]?.bytes,
              }),
            );
            served.forEach((entry, index) =>
              known.set(entry.path, {
                size: sizes[index]?.size ?? 0,
                bytes: candidates.includes(entry.object) ? inline.get(entry.object) : undefined,
              }),
            );
            return { fits: true as const, newFormat, manifest, known };
          });
        const formatOf = (bytes: Uint8Array | null | undefined) =>
          bytes !== null &&
          bytes !== undefined &&
          isNewFormatMajor(
            appsMajorOfManifest(new TextDecoder("utf-8", { fatal: false }).decode(bytes)),
          );
        const manifest = entries.find((entry) => entry.path === "package.json");
        const built = entries.some((entry) => entry.path.startsWith(builtPageSourcePrefix));
        const today = yield* gather(false);
        const gathered = today.fits
          ? today
          : manifest === undefined ||
              !built ||
              !formatOf(
                today.manifest ??
                  (yield* tokens.blobs(id, [manifest.object], "bytes", sourceLimits.bytes))[0]
                    ?.bytes,
              )
            ? today
            : yield* gather(true);
        if (!gathered.fits) return yield* new SourceError({ reason: "limit" });
        const newFormat = gathered.newFormat || (built && formatOf(gathered.manifest));
        const { code, served } = classify(newFormat);
        const sizeOf = (path: string) => gathered.known.get(path)?.size ?? 0;
        if (
          newFormat !== gathered.newFormat &&
          (!sourceFits(
            code.length,
            code.reduce((sum, entry) => sum + sizeOf(entry.path), 0),
          ) ||
            !publicFits(
              served.length,
              served.reduce((sum, entry) => sum + sizeOf(entry.path), 0),
              Math.max(0, ...served.map((entry) => sizeOf(entry.path))),
            ))
        )
          return yield* new SourceError({ reason: "limit" });
`,
  ],
  [
    `        for (const [index, entry] of code.entries()) {
          const bytes = codeBlobs[index]?.bytes;
`,
    `        for (const entry of code) {
          const bytes = gathered.known.get(entry.path)?.bytes;
`,
  ],
  [
    `        for (const [index, entry] of served.entries()) {
          const size = sizes[index]?.size ?? 0;
          const bytes = candidates.includes(entry.object) ? inline.get(entry.object) : undefined;
`,
    `        for (const entry of served) {
          const bytes = gathered.known.get(entry.path)?.bytes;
`,
  ],
  [
    `              ? { path: entry.path, object: entry.object, size }
`,
    `              ? { path: entry.path, object: entry.object, size: sizeOf(entry.path) }
`,
  ],
] as const;

const derived = [
  ["infrastructure/auth.ts", "infrastructure/auth-apps.ts", authEdits],
  ["infrastructure/executor.ts", "infrastructure/executor-apps.ts", edits],
  ["main.ts", "main-apps.ts", mainEdits],
  ["contracts/api.ts", "contracts/api-apps.ts", contractEdits],
  [
    "../../../../packages/app-source/src/implementation/cloudflare-git.ts",
    "../../../../packages/app-source/src/implementation/cloudflare-git-apps.ts",
    gitEdits,
  ],
] as const;

const derive = (source: string, changes: ReadonlyArray<readonly [string, string]>) =>
  changes.reduce<{ readonly text: string; readonly missing: ReadonlyArray<string> }>(
    ({ text, missing }, [anchor, replacement]) =>
      text.split(anchor).length === 2
        ? { text: text.replace(anchor, replacement), missing }
        : { text, missing: [...missing, anchor.trim()] },
    { text: source, missing: [] },
  );

const read = (path: string) => readFile(new URL(path, directory), "utf8");
const write = process.argv.includes("--write");
const stale: Array<string> = [];
for (const [original, copy] of pairs) {
  const [a, b] = await Promise.all([read(original), read(copy).catch(() => "")]);
  if (a === b) continue;
  if (write) await writeFile(new URL(copy, directory), a);
  else stale.push(`${copy} differs from ${original}`);
}
for (const [original, variant, changes] of derived) {
  const { text, missing } = derive(await read(original), changes);
  if (missing.length > 0) {
    stale.push(
      `${original} no longer holds exactly one of each line ${variant} changes:\n${missing.map((line) => `    ${line}`).join("\n")}\n  Update the edits in this script to match.`,
    );
    continue;
  }
  const current = await read(variant).catch(() => "");
  if (current === text) continue;
  if (write) await writeFile(new URL(variant, directory), text);
  else stale.push(`${variant} is not ${original} with this script's edits`);
}
if (stale.length > 0) {
  console.error(
    `${stale.join("\n")}\nThe new-format platform's variants run today's code from these files. Regenerate them:\n  node apps/hosted/cloud/scripts/check-apps-platform-copies.ts --write`,
  );
  process.exit(1);
}
console.log(
  write
    ? "Wrote the new-format platform's copies and variants of today's modules."
    : "The new-format platform's copies and variants of today's modules match their originals.",
);
