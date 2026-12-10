import { sourceDisplay, sourceDisplayFile } from "./implementation/source-display.ts";
import { newFormatDeployFacts } from "@executor-js/sdk/core";
import {
  AppAccessDenied,
  AppIdentity,
  appManagementApi,
  FullListingNameRequired,
  type AppCapabilities,
} from "./contracts/api.ts";
export * from "./contracts/api.ts";
export {
  frameworkDocumentation,
  frameworkHandlers,
  frameworkRoutes,
  newFormatFrameworkDocumentation,
} from "./implementation/framework.ts";
import { Array as Arr, Context, Effect, Layer, Option, Schema } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/http-api";
import { AppGitProtocol } from "./contracts/git.ts";
import {
  BundleError,
  decodeDataUriIcon,
  PackageRegistryError,
  PackageRegistryHost,
  SemVer,
  VersionManifest,
  sourceFileBytes,
} from "@executor-js/app-atproto";
import {
  AppId,
  AppSlug,
  AppSlugTaken,
  AppNotFound,
  PublicListingIconsHost,
  RepositoryHost,
  SourceCommit,
  SourceError,
  SourceFilePath,
  StorageError,
  RegistryError,
  Publication,
  PublicationIcon,
  PublicationSnapshot,
  PackageName,
  packageScope,
  packageNameFromRevision,
  publicationForRevision,
  publicationsForRevision,
  readinessForRevision,
  registryForRevision,
  requestWireRevision,
  scopedNameFor,
  wireRevisionHeader,
  JsonObject,
  type SourceFiles,
  type App,
  type Executor,
} from "@executor-js/sdk/core";

export class AppManagementHost extends Context.Service<
  AppManagementHost,
  Effect.Effect<
    {
      readonly executor: Executor;
      readonly access: (
        apps: ReadonlyArray<App>,
        identity: Context.Service.Shape<typeof AppIdentity>,
      ) => Effect.Effect<ReadonlyArray<AppCapabilities>, AppAccessDenied | StorageError>;
    },
    StorageError
  >
>()("apps/ManagementHost") {}
export class AppGitOrigins extends Context.Service<
  AppGitOrigins,
  (request: HttpServerRequest.HttpServerRequest) => readonly [string, ...string[]]
>()("apps/GitOrigins") {}
const gitRemote = (scope: string, app: App) =>
  Effect.gen(function* () {
    const [origin] = (yield* AppGitOrigins)(yield* HttpServerRequest.HttpServerRequest);
    const path = `/git/${encodeURIComponent(scope)}/${app.slug}.git`;
    return { path, url: origin + path };
  });
const clientRevision = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
  requestWireRevision(request.headers),
).pipe(Effect.tap((revision) => Effect.annotateCurrentSpan("executor.wire_revision", revision)));
export class AppGitAccess extends Context.Service<
  AppGitAccess,
  {
    readonly authenticate: (
      request: HttpServerRequest.HttpServerRequest,
      scope: string,
    ) => Effect.Effect<Context.Service.Shape<typeof AppIdentity>, AppAccessDenied | StorageError>;
  }
>()("apps/GitAccess") {}

const writeIdentity = AppIdentity.pipe(
  Effect.flatMap((identity) =>
    identity.canWrite
      ? Effect.succeed(identity)
      : Effect.fail(new AppAccessDenied({ reason: "forbidden" })),
  ),
);
type ManagementHost = Effect.Success<Context.Service.Shape<typeof AppManagementHost>>;
const capabilitiesOf = (
  host: ManagementHost,
  apps: ReadonlyArray<App>,
  identity: Context.Service.Shape<typeof AppIdentity>,
) =>
  host
    .access(apps, identity)
    .pipe(
      Effect.flatMap((access) =>
        access.length === apps.length ? Effect.succeed(access) : Effect.fail(new StorageError()),
      ),
    );
const capabilities = (
  host: ManagementHost,
  app: App,
  identity: Context.Service.Shape<typeof AppIdentity>,
) =>
  capabilitiesOf(host, [app], identity).pipe(
    Effect.flatMap(([access]) =>
      access === undefined ? Effect.fail(new StorageError()) : Effect.succeed(access),
    ),
  );
const projectApp = <A extends App>(
  host: ManagementHost,
  app: A,
  identity: Context.Service.Shape<typeof AppIdentity>,
) => capabilities(host, app, identity).pipe(Effect.as(app));
const ownedSource = (
  host: ManagementHost,
  identity: Context.Service.Shape<typeof AppIdentity>,
  id: AppId,
  edit = false,
) =>
  Effect.gen(function* () {
    if (identity.appIds !== undefined && !identity.appIds.includes(id))
      return yield* new AppAccessDenied({ reason: "forbidden" });
    const app = yield* host.executor.apps.get(
      identity.readOwner === null ? { app: id } : { owner: identity.readOwner, app: id },
    );
    const access = yield* capabilities(host, app, identity);
    if (!access.manage || (edit && !access.edit))
      return yield* new AppAccessDenied({ reason: "forbidden" });
    return { app, access };
  });
const editIdentity = (app: AppId) =>
  writeIdentity.pipe(
    Effect.flatMap((identity) =>
      identity.protectedApps.includes(app)
        ? Effect.fail(new AppAccessDenied({ reason: "forbidden" }))
        : Effect.succeed(identity),
    ),
  );
const authoring = (id: AppId) =>
  Effect.gen(function* () {
    const identity = yield* AppIdentity;
    const host = yield* Effect.flatten(AppManagementHost);
    const { app, access } = yield* ownedSource(host, identity, id);
    const canEdit = identity.canWrite && access.edit && !identity.protectedApps.includes(id);
    const { publishing } = yield* host.executor.publications
      .status()
      .pipe(Effect.mapError(() => new StorageError()));
    const remote = yield* gitRemote(identity.scope, app);
    return {
      app,
      host,
      metadata: {
        namespace: identity.namespace,
        gitPath: remote.path,
        gitUrl: remote.url,
        canEdit,
        canPublish: canEdit && publishing && identity.namespace !== null,
      },
    };
  });
const nameAddressHolder = (
  host: ManagementHost,
  identity: Context.Service.Shape<typeof AppIdentity>,
  error: AppSlugTaken,
) =>
  Effect.gen(function* () {
    const [holder] = yield* host.executor.apps.list({ owner: error.owner, slug: error.slug });
    if (
      holder === undefined ||
      (identity.appIds !== undefined && !identity.appIds.includes(holder.id))
    )
      return error;
    const access = yield* capabilities(host, holder, identity);
    return access.visible
      ? new AppSlugTaken({ ...error, existing: { app: holder.id, name: holder.name } })
      : error;
  }).pipe(
    Effect.orElseSucceed(() => error),
    Effect.flatMap(Effect.fail),
  );
const workspaceSource = (id: AppId) =>
  Effect.gen(function* () {
    const { app, host, metadata } = yield* authoring(id);
    const source = yield* host.executor.apps.workspace({ owner: app.owner, app: id });
    const { canPublish, ...fields } = metadata;
    return {
      ...source,
      ...fields,
      publication: readinessForRevision(
        yield* clientRevision,
        canPublish && metadata.namespace !== null
          ? yield* host.executor.publications.preview({
              owner: app.owner,
              namespace: metadata.namespace,
              app: app.id,
              files: source.files,
            })
          : null,
      ),
    };
  });
const packageRegistry = Effect.serviceOption(PackageRegistryHost).pipe(
  Effect.flatMap((host) =>
    Option.isNone(host)
      ? Effect.fail(new PackageRegistryError({ reason: "unsupported" }))
      : host.value,
  ),
);
const PackageJson = Schema.Struct({
  name: PackageName,
  version: SemVer,
  description: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  executor: Schema.optional(Schema.Struct({ title: Schema.optional(Schema.String) })),
});
const versionManifest = (files: SourceFiles) =>
  Effect.gen(function* () {
    const file = files.find((entry) => entry.path === "package.json");
    if (file === undefined || "object" in file || "encoding" in file)
      return yield* new PackageRegistryError({ reason: "invalid-manifest" });
    const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))(
      file.content,
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PackageJson)));
    return yield* Schema.decodeUnknownEffect(VersionManifest)({
      name: document.name,
      version: document.version,
      ...(document.description === undefined ? {} : { description: document.description }),
      ...(document.license === undefined ? {} : { license: document.license }),
      ...(document.dependencies === undefined ? {} : { dependencies: document.dependencies }),
      ...(document.executor?.title === undefined
        ? {}
        : { executor: { title: document.executor.title } }),
    });
  }).pipe(
    Effect.mapError((error) =>
      Schema.is(PackageRegistryError)(error)
        ? error
        : new PackageRegistryError({ reason: "invalid-manifest" }),
    ),
  );
const bundleFiles = (
  files: SourceFiles,
  readFile: (path: string) => Effect.Effect<Uint8Array, BundleError>,
) =>
  Effect.forEach(files, (file) =>
    sourceFileBytes(file, readFile).pipe(Effect.map((bytes) => ({ path: file.path, bytes }))),
  ).pipe(Effect.mapError(() => new PackageRegistryError({ reason: "invalid-source" })));
const publishingIdentity = AppIdentity.pipe(
  Effect.flatMap((identity) =>
    identity.namespace === null
      ? Effect.fail(new AppAccessDenied({ reason: "forbidden" }))
      : Effect.succeed({ ...identity, namespace: identity.namespace }),
  ),
);
const privateBundleUrl =
  (
    registry: Effect.Success<typeof packageRegistry>,
    route: string,
    params: { readonly [key: string]: string | undefined },
  ) =>
  (did: string, cid: string) =>
    `${registry.origin}${route.replace(":organization", encodeURIComponent(params.organization ?? ""))}?${new URLSearchParams({ did, cid }).toString()}`;
const publishingHandle = (
  registry: Effect.Success<typeof packageRegistry>,
  identity: Effect.Success<typeof publishingIdentity>,
  name: PackageName,
) =>
  Effect.gen(function* () {
    const scope = packageScope(name);
    if (scope === identity.namespace) return scope;
    const publisher = yield* registry.publisherIdentity(identity.owner);
    if (publisher.customHandle === scope) return scope;
    return yield* new PackageRegistryError({ reason: "forbidden" });
  });
export const appManagementHandlers = <I extends HttpApiMiddleware.AnyId, S, Id extends string>(
  api: ReturnType<typeof appManagementApi<I, S>>,
  apiId: Id,
) => {
  const bundleRoute = api.groups.appManagement.endpoints.packageBundle.path;
  const reader = (
    registry: Effect.Success<typeof packageRegistry>,
    owner: Context.Service.Shape<typeof AppIdentity>["owner"],
    params: { readonly [key: string]: string | undefined },
  ) => ({ owner, privateBundleUrl: privateBundleUrl(registry, bundleRoute, params) });
  return HttpApiBuilder.group(HttpApi.make(apiId).addHttpApi(api), "appManagement", (h) =>
    h
      .handle("list", () =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const apps = yield* host.executor.apps.list({
            ...(identity.readOwner === null ? {} : { owner: identity.readOwner }),
            ids: identity.appIds,
          });
          const access = yield* capabilitiesOf(host, apps, identity);
          return Arr.zip(apps, access).flatMap(([app, { visible }]) => (visible ? [app] : []));
        }),
      )
      .handle("create", ({ payload }) =>
        Effect.gen(function* () {
          const identity = yield* writeIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          return yield* host.executor.apps.create({ ...payload, owner: identity.owner }).pipe(
            Effect.catchTag("AppSlugTaken", (error) => nameAddressHolder(host, identity, error)),
            Effect.flatMap((app) => projectApp(host, app, identity)),
          );
        }),
      )
      .handle("authoring", ({ params }) =>
        authoring(params.app).pipe(Effect.map(({ metadata }) => metadata)),
      )
      .handle("source", ({ params }) => workspaceSource(params.app))
      .handle("sourceDisplay", ({ params }) =>
        workspaceSource(params.app).pipe(Effect.flatMap(sourceDisplay)),
      )
      .handle("sourceDisplayFile", ({ params, query }) =>
        Effect.gen(function* () {
          const { app, host } = yield* authoring(params.app);
          const files = yield* host.executor.apps.revision({
            owner: app.owner,
            app: app.id,
            commit: params.commit,
          });
          return yield* sourceDisplayFile(files, query.path);
        }),
      )
      .handle("commit", ({ params, payload }) =>
        Effect.gen(function* () {
          const identity = yield* editIdentity(params.app);
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app, true);
          return yield* host.executor.apps.commit({
            ...payload,
            owner: app.owner,
            app: params.app,
          });
        }),
      )
      .handle("deploy", ({ params, payload }) =>
        Effect.gen(function* () {
          const identity = yield* editIdentity(params.app);
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app, true);
          const deployed = yield* host.executor.apps.deploy({
            owner: app.owner,
            app: app.id,
            ...payload,
          });
          return {
            app: yield* projectApp(host, deployed.app, identity),
            version: deployed.version,
            ...(deployed.accountChanges === undefined
              ? deployed.warnings === undefined
                ? {}
                : { warnings: deployed.warnings }
              : newFormatDeployFacts(deployed)),
          };
        }),
      )
      .handle("copy", ({ payload }) =>
        Effect.gen(function* () {
          const identity = yield* writeIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const from =
            "app" in payload.from
              ? (yield* ownedSource(host, identity, payload.from.app)).app.id
              : {
                  ...payload.from,
                  package: yield* packageNameFromRevision(
                    host.executor.registry,
                    yield* clientRevision,
                    payload.from.package,
                  ),
                };
          return yield* host.executor.apps
            .copy({
              owner: identity.owner,
              from,
              name: payload.name,
            })
            .pipe(
              Effect.catchTag("AppSlugTaken", (error) => nameAddressHolder(host, identity, error)),
              Effect.flatMap((app) => projectApp(host, app, identity)),
            );
        }),
      )
      .handle("git", ({ params }) =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app);
          return yield* gitRemote(identity.scope, app);
        }),
      )
      .handle("history", ({ params }) =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app);
          return yield* host.executor.apps.history({ owner: app.owner, app: app.id });
        }),
      )
      .handle("publish", ({ params, payload }) =>
        Effect.gen(function* () {
          const identity = yield* editIdentity(params.app);
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app, true);
          if (app.copiedFrom?.name === "@executor.sh/executor")
            return yield* new RegistryError({ reason: "forbidden" });
          if (identity.namespace === null)
            return yield* new AppAccessDenied({ reason: "forbidden" });
          const revision = yield* clientRevision;
          return yield* host.executor.publications
            .publish({
              owner: identity.owner,
              namespace: identity.namespace,
              app: params.app,
              ...payload,
            })
            .pipe(
              Effect.mapError((error) =>
                Schema.is(RegistryError)(error) && error.reason === "unsupported"
                  ? new AppAccessDenied({ reason: "forbidden" })
                  : error,
              ),
              Effect.flatMap((published) =>
                publicationForRevision(host.executor.registry, revision, published),
              ),
            );
        }),
      )
      .handle("publishVersion", ({ params, payload }) =>
        Effect.gen(function* () {
          const registry = yield* packageRegistry;
          yield* editIdentity(params.app);
          const identity = yield* publishingIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const { app } = yield* ownedSource(host, identity, params.app, true);
          if (app.copiedFrom?.name === "@executor.sh/executor")
            return yield* new PackageRegistryError({ reason: "forbidden" });
          const files = yield* host.executor.apps.revision({
            owner: app.owner,
            app: app.id,
            commit: payload.commit,
          });
          const manifest = yield* versionManifest(files);
          const handle = yield* publishingHandle(registry, identity, manifest.name);
          const readiness = yield* host.executor.publications.preview({
            owner: app.owner,
            namespace: handle,
            app: app.id,
            files,
          });
          if (readiness.status === "blocked")
            return yield* new PackageRegistryError({
              reason:
                readiness.issue.reason === "forbidden-scope" ||
                readiness.issue.reason === "name-taken"
                  ? "forbidden"
                  : readiness.issue.reason === "limit" ||
                      readiness.issue.reason === "invalid-source"
                    ? "invalid-source"
                    : "invalid-manifest",
            });
          const resolvedIcon = yield* host.executor[PublicListingIconsHost]
            .resolveForApp({
              owner: app.owner,
              app: app.id,
              commit: payload.commit,
              files,
            })
            .pipe(Effect.catch(() => Effect.succeed(undefined)));
          const icon = resolvedIcon === undefined ? undefined : decodeDataUriIcon(resolvedIcon.src);
          return yield* registry.publish({
            owner: identity.owner,
            app: app.id,
            privateBundleUrl: privateBundleUrl(registry, bundleRoute, params),
            handle,
            name: manifest.name,
            manifest,
            files: yield* bundleFiles(files, (path) =>
              host.executor[PublicListingIconsHost]
                .readRevisionFile({
                  owner: app.owner,
                  app: app.id,
                  commit: payload.commit,
                  path,
                })
                .pipe(Effect.mapError(() => new BundleError({ reason: "invalid-format" }))),
            ),
            ...(icon === undefined ? {} : { icon }),
            commit: payload.commit,
            visibility: payload.visibility ?? "public",
          });
        }),
      )
      .handle("labelPackageVersion", ({ params, payload }) =>
        Effect.gen(function* () {
          const registry = yield* packageRegistry;
          yield* writeIdentity;
          const identity = yield* publishingIdentity;
          const handle = yield* publishingHandle(registry, identity, payload.package);
          const app = yield* registry.packageApp(identity.owner, payload.package);
          if (app === null) return yield* new PackageRegistryError({ reason: "not-found" });
          yield* editIdentity(app);
          yield* ownedSource(yield* Effect.flatten(AppManagementHost), identity, app, true);
          return yield* registry.label(reader(registry, identity.owner, params), handle, payload);
        }),
      )
      .handle("publisher", () =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.publisherIdentity(identity.owner);
        }),
      )
      .handle("claimPublisherDomain", ({ payload }) =>
        Effect.gen(function* () {
          const identity = yield* writeIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.claimHandle(identity.owner, payload.domain);
        }),
      )
      .handle("removePublisherDomain", () =>
        Effect.gen(function* () {
          const identity = yield* writeIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.clearHandle(identity.owner);
        }),
      )
      .handle("packages", () =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.owned(identity.owner);
        }),
      )
      .handle("resolvePackage", ({ params, query }) =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.resolve(query, reader(registry, identity.owner, params));
        }),
      )
      .handle("packageBundle", ({ query }) =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const registry = yield* packageRegistry;
          return yield* registry.bundle(query.did, query.cid, identity.owner);
        }),
      )
      .handle("catalog", ({ query }) =>
        Effect.gen(function* () {
          const host = yield* Effect.flatten(AppManagementHost);
          return yield* registryForRevision(host.executor.registry, yield* clientRevision).list(
            query,
          );
        }),
      )
      .handle("published", () =>
        Effect.gen(function* () {
          const identity = yield* AppIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const revision = yield* clientRevision;
          return yield* host.executor.publications
            .owned({ owner: identity.owner })
            .pipe(
              Effect.flatMap((all) =>
                publicationsForRevision(host.executor.registry, revision, all),
              ),
            );
        }),
      )
      .handle("unpublish", ({ payload }) =>
        Effect.gen(function* () {
          const identity = yield* writeIdentity;
          const host = yield* Effect.flatten(AppManagementHost);
          const { publishing } = yield* host.executor.publications.status();
          const fullName = scopedNameFor(payload.package);
          if (publishing && Option.isSome(fullName) && (yield* clientRevision) < 1)
            return yield* new FullListingNameRequired({
              name: payload.package,
              fullName: fullName.value,
            });
          return yield* host.executor.publications
            .unpublish({ owner: identity.owner, package: payload.package })
            .pipe(
              Effect.mapError((error) =>
                Schema.is(RegistryError)(error) && error.reason === "unsupported"
                  ? new AppAccessDenied({ reason: "forbidden" })
                  : error,
              ),
            );
        }),
      ),
  );
};
export const appManagementRoutes = <I extends HttpApiMiddleware.AnyId, S>(
  api: ReturnType<typeof appManagementApi<I, S>>,
) => {
  return HttpApiBuilder.layer(api).pipe(Layer.provide(appManagementHandlers(api, api.identifier)));
};

export const registryRoutes = (() => {
  const api = HttpApi.make("app-registry").add(
    HttpApiGroup.make("registry").add(
      HttpApiEndpoint.get("list", "/api/registry/apps", {
        query: { name: Schema.optional(PackageName) },
        success: Schema.Array(Publication),
        error: RegistryError,
      }),
      HttpApiEndpoint.get("snapshot", "/api/registry/source", {
        query: { name: PackageName, commit: SourceCommit },
        success: PublicationSnapshot,
        error: RegistryError,
      }),
      HttpApiEndpoint.get("file", "/api/registry/file", {
        query: { name: PackageName, commit: SourceCommit, path: SourceFilePath },
        success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
        error: RegistryError,
      }),
      HttpApiEndpoint.get("icon", "/api/registry/icon", {
        query: { name: PackageName, commit: SourceCommit },
        success: PublicationIcon,
        error: RegistryError,
      }),
    ),
  );
  const publicRegistry = Effect.flatten(AppManagementHost).pipe(
    Effect.mapError(() => new RegistryError({ reason: "storage" })),
    Effect.flatMap((host) =>
      Effect.map(clientRevision, (revision) =>
        registryForRevision(host.executor.registry, revision),
      ),
    ),
  );
  const anyOrigin = HttpRouter.middleware(
    HttpMiddleware.cors({ allowedMethods: ["GET"], maxAge: 86400 }),
  ).layer;
  const cacheControl = HttpRouter.middleware((httpApp) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const response = yield* httpApp;
      if (request.method !== "GET" || response.status !== 200) return response;
      const parsed = new URL(request.url, "http://executor.invalid");
      const pathname = parsed.pathname;
      const existingVary = response.headers.vary;
      const vary =
        existingVary === undefined || existingVary === ""
          ? wireRevisionHeader
          : existingVary
                .split(",")
                .some((token) => token.trim().toLowerCase() === wireRevisionHeader)
            ? existingVary
            : `${existingVary}, ${wireRevisionHeader}`;
      if (pathname === "/api/registry/apps") {
        return HttpServerResponse.setHeaders(response, {
          "cache-control": "public, max-age=0, must-revalidate",
          vary,
        });
      }
      if (
        pathname === "/api/registry/source" ||
        pathname === "/api/registry/file" ||
        pathname === "/api/registry/icon"
      ) {
        const commit = parsed.searchParams.get("commit");
        const revision = requestWireRevision(request.headers);
        const etag =
          commit !== null && Schema.is(SourceCommit)(commit)
            ? `W/"${commit}-r${revision}"`
            : undefined;
        const headers: Record<string, string> = {
          "cache-control": "public, max-age=0, must-revalidate",
          vary,
          ...(etag === undefined ? {} : { etag }),
        };
        const ifNoneMatch = request.headers["if-none-match"];
        if (
          etag !== undefined &&
          ifNoneMatch !== undefined &&
          ifNoneMatch.split(",").some((token) => token.trim() === etag || token.trim() === "*")
        ) {
          return HttpServerResponse.empty({ status: 304, headers });
        }
        return HttpServerResponse.setHeaders(response, headers);
      }
      return response;
    }),
  ).layer;
  return Layer.mergeAll(
    HttpApiBuilder.layer(api).pipe(
      Layer.provide(
        HttpApiBuilder.group(api, "registry", (h) =>
          h
            .handle("list", ({ query }) =>
              Effect.flatMap(publicRegistry, (registry) => registry.list(query)),
            )
            .handle("snapshot", ({ query }) =>
              Effect.flatMap(publicRegistry, (registry) => registry.snapshot(query)),
            )
            .handle("file", ({ query }) =>
              Effect.flatMap(publicRegistry, (registry) => registry.file(query)),
            )
            .handle("icon", ({ query }) =>
              Effect.flatMap(publicRegistry, (registry) => registry.icon(query)),
            ),
        ),
      ),
    ),
    HttpRouter.add("OPTIONS", "/api/registry/*", HttpServerResponse.empty({ status: 204 })),
  ).pipe(Layer.provide(cacheControl), Layer.provide(anyOrigin));
})();

export const gitRoutes = (() => {
  const api = HttpApi.make("app-git").add(AppGitProtocol.prefix("/git"));
  const handle = Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const scope = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(params.owner);
    const identity = yield* (yield* AppGitAccess).authenticate(request, scope);
    const slug = yield* Schema.decodeUnknownEffect(AppSlug)(
      params.repo?.replace(/\.git$/, ""),
    ).pipe(Effect.mapError(() => new AppAccessDenied({ reason: "forbidden" })));
    const host = yield* Effect.flatten(AppManagementHost);
    const matches = (yield* host.executor.apps.list({
      ...(identity.readOwner === null ? {} : { owner: identity.readOwner }),
      ids: identity.appIds,
    })).filter((app) => app.slug === slug);
    const match = matches[0];
    if (matches.length !== 1 || match === undefined)
      return yield* new AppAccessDenied({ reason: "forbidden" });
    const { app, access } = yield* ownedSource(host, identity, match.id);
    if (app.slug !== slug) return yield* new AppAccessDenied({ reason: "forbidden" });
    const url = new URL(request.url, "http://executor.invalid");
    const write =
      url.pathname.endsWith("/git-receive-pack") ||
      url.searchParams.get("service") === "git-receive-pack";
    if (write && (!identity.canWrite || !access.edit || identity.protectedApps.includes(app.id)))
      return yield* new AppAccessDenied({ reason: "forbidden" });
    return HttpServerResponse.fromWeb(
      yield* host.executor[RepositoryHost].request(
        { owner: app.owner, app: app.id },
        yield* HttpServerRequest.toWeb(request),
      ),
    ).pipe(HttpServerResponse.setHeader("cache-control", "no-store"));
  }).pipe(
    Effect.catch((error) => {
      const headers = {
        "www-authenticate": 'Basic realm="Executor Git"',
        "cache-control": "no-store",
      };
      if (Schema.is(AppAccessDenied)(error) || Schema.is(AppNotFound)(error))
        return Effect.succeed(HttpServerResponse.empty({ status: 401, headers }));
      const source = Schema.is(SourceError)(error) ? error : new SourceError({ reason: "git" });
      return Effect.succeed(
        HttpServerResponse.text(`${source.message}\n`, {
          status: source.reason === "protected" ? 403 : source.reason === "limit" ? 413 : 503,
          headers,
        }),
      );
    }),
  );
  return HttpApiBuilder.layer(api).pipe(
    Layer.provide(
      HttpApiBuilder.group(api, "protocol", (h) =>
        h
          .handleRaw("infoRefs", () => handle)
          .handleRaw("uploadPack", () => handle)
          .handleRaw("receivePack", () => handle),
      ),
    ),
  );
})();
