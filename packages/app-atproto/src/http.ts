import { Context, Effect, Layer, Option, Schema } from "effect";
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { PackageName, packageScope, parseRegistryPublisherSegment } from "@executor-js/sdk/core";
import {
  bundleMimeType,
  Collection,
  Did,
  iconMimeTypes,
  readmeMimeType,
} from "./contracts/lexicons.ts";
import {
  ExploreListing,
  ExploreQuery,
  PackageRegistryError,
  PackageView,
  previewPathPrefix,
  ResolvedVersion,
  ResolveQuery,
  skillPathPrefix,
} from "./contracts/registry.ts";
import { PREVIEW_CSP_HEADER } from "../../apps-next/src/preview/entry.ts";
import {
  catalogListingNamed,
  catalogReadmePath,
  withCatalogListings,
  type ExploreCatalogService,
} from "./implementation/explore-catalog.ts";
import type { PackageRegistry } from "./implementation/registry.ts";

export class PackageRegistryHost extends Context.Service<
  PackageRegistryHost,
  Effect.Effect<PackageRegistry, PackageRegistryError>
>()("apps/PackageRegistryHost") {}

export class ExploreCatalog extends Context.Service<ExploreCatalog, ExploreCatalogService>()(
  "apps/ExploreCatalog",
) {}

export const packageRegistryApi = HttpApi.make("package-registry").add(
  HttpApiGroup.make("packageRegistry").add(
    HttpApiEndpoint.get("resolve", "/api/registry/resolve", {
      query: ResolveQuery,
      success: ResolvedVersion,
      error: PackageRegistryError,
    }),
    HttpApiEndpoint.get("package", "/api/registry/package", {
      query: { name: PackageName },
      success: PackageView,
      error: PackageRegistryError,
    }),
    HttpApiEndpoint.get("explore", "/api/registry/explore", {
      query: ExploreQuery,
      success: Schema.Array(ExploreListing),
      error: PackageRegistryError,
    }),
  ),
);

const registry = Effect.flatten(PackageRegistryHost);

const exploreNamed = (name: string) =>
  Effect.gen(function* () {
    const service = yield* registry;
    const catalog = yield* Effect.serviceOption(ExploreCatalog);
    const published = yield* service.explore(name);
    if (Option.isNone(catalog) || published.length > 0) return published;
    const template = catalogListingNamed(yield* catalog.value.listings, name);
    if (template === undefined) return published;
    const declared =
      template.declared === template.listing.name ? [] : yield* service.explore(template.declared);
    return declared.length > 0 ? declared : [template.listing];
  });

const exploreAll = Effect.gen(function* () {
  const service = yield* registry;
  const catalog = yield* Effect.serviceOption(ExploreCatalog);
  if (Option.isNone(catalog)) return yield* service.explore();
  const [published, templates] = yield* Effect.all([service.explore(), catalog.value.listings], {
    concurrency: 2,
  });
  return withCatalogListings(published, templates);
});

const explore = (query: ExploreQuery) => {
  if (query.name !== undefined) return exploreNamed(query.name);
  if (query.handle === undefined) return exploreAll;
  const handle = parseRegistryPublisherSegment(query.handle);
  if (Option.isNone(handle)) return Effect.succeed<ReadonlyArray<ExploreListing>>([]);
  return Effect.map(exploreAll, (listings) =>
    listings.filter((listing) => packageScope(listing.name) === handle.value),
  );
};

const searchParams = Effect.map(
  HttpServerRequest.HttpServerRequest,
  (request) => new URL(request.url, "http://executor.invalid").searchParams,
);

const catalogReadme = Effect.gen(function* () {
  const catalog = yield* Effect.serviceOption(ExploreCatalog);
  const entry = (yield* searchParams).get("entry");
  const readme =
    Option.isNone(catalog) || entry === null || entry === "" || entry.length > 128
      ? Option.none<string>()
      : yield* catalog.value.readme(entry);
  return Option.match(readme, {
    onNone: () =>
      HttpServerResponse.text("No catalog template has this entry.", {
        status: 404,
        headers: { "cache-control": "public, max-age=60" },
      }),
    onSome: (content) =>
      HttpServerResponse.text(content, {
        contentType: "text/markdown; charset=utf-8",
        headers: {
          "cache-control": "public, max-age=300, stale-while-revalidate=3600",
          "content-security-policy": "default-src 'none'; sandbox",
          "x-content-type-options": "nosniff",
        },
      }),
  });
}).pipe(
  Effect.catchTag("ExploreCatalogUnavailable", () =>
    Effect.succeed(
      HttpServerResponse.text("The app catalog is unavailable. Try again shortly.", {
        status: 502,
        headers: { "cache-control": "no-store" },
      }),
    ),
  ),
);

const xrpcError = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ error, message }, { status });

const xrpc = <E, R>(
  method: string,
  handle: (
    params: URLSearchParams,
    registry: PackageRegistry,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  HttpRouter.add(
    "GET",
    `/xrpc/${method}`,
    Effect.gen(function* () {
      return yield* handle(yield* searchParams, yield* registry);
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          Schema.is(PackageRegistryError)(error) && error.reason !== "storage"
            ? xrpcError(400, "InvalidRequest", error.message)
            : xrpcError(500, "InternalServerError", "The package registry is unavailable."),
        ),
      ),
    ),
  );

const required = (params: URLSearchParams, name: string) => {
  const value = params.get(name);
  return value === null || value === "" ? undefined : value;
};

const recordKeyParams = (params: URLSearchParams) => {
  const repo = required(params, "repo");
  const collection = Schema.decodeUnknownOption(Collection)(params.get("collection"));
  return repo === undefined || collection._tag === "None"
    ? undefined
    : { repo, collection: collection.value };
};

const immutable = { "cache-control": "public, max-age=31536000, immutable" };
const safeBlobMimeTypes: ReadonlySet<string> = new Set([
  ...iconMimeTypes,
  readmeMimeType,
  bundleMimeType,
]);
const blobContentType = (mimeType: string | null) =>
  mimeType !== null && safeBlobMimeTypes.has(mimeType) ? mimeType : "application/octet-stream";

const previewTypes: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "preview.js": "text/javascript; charset=utf-8",
  "preview.css": "text/css; charset=utf-8",
  "_executor/icon.svg": "image/svg+xml",
};

const previewRoute = HttpRouter.add(
  "GET",
  `${previewPathPrefix}*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const parts = new URL(request.url, "http://executor.invalid").pathname
      .slice(previewPathPrefix.length)
      .split("/");
    const [rawDid, cid, ...rest] = parts;
    const file = rest.join("/");
    const did = Schema.decodeUnknownOption(Did)(
      rawDid === undefined ? undefined : decodeURIComponent(rawDid),
    );
    const contentType = previewTypes[file];
    const headers = {
      "cache-control": "public, max-age=0, must-revalidate",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy":
        file === "index.html" ? PREVIEW_CSP_HEADER : "default-src 'none'; sandbox",
    };
    if (did._tag === "None" || cid === undefined || contentType === undefined)
      return HttpServerResponse.empty({ status: 404, headers });
    const bytes = yield* (yield* registry).previewFile(did.value, cid, file);
    const etag = `W/"${cid}"`;
    const ifNoneMatch = request.headers["if-none-match"];
    if (
      ifNoneMatch !== undefined &&
      ifNoneMatch.split(",").some((token) => token.trim() === etag || token.trim() === "*")
    )
      return HttpServerResponse.empty({ status: 304, headers: { ...headers, etag } });
    return HttpServerResponse.uint8Array(bytes, {
      contentType,
      headers: { ...headers, etag },
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.empty({
          status: Schema.is(PackageRegistryError)(error) && error.reason !== "storage" ? 404 : 503,
          headers: { "cache-control": "no-store" },
        }),
      ),
    ),
  ),
);

const skillRoute = HttpRouter.add(
  "GET",
  `${skillPathPrefix}*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const parts = new URL(request.url, "http://executor.invalid").pathname
      .slice(skillPathPrefix.length)
      .split("/");
    const [rawDid, rawVersionRkey, rawSkill, ...rest] = parts;
    const headers = {
      "cache-control": "public, max-age=0, must-revalidate",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; sandbox",
    };
    let decodedDid: string | undefined;
    let decodedVersionRkey: string | undefined;
    let decodedSkill: string | undefined;
    let decodedFile: string | undefined;
    try {
      decodedDid = rawDid === undefined ? undefined : decodeURIComponent(rawDid);
      decodedVersionRkey =
        rawVersionRkey === undefined ? undefined : decodeURIComponent(rawVersionRkey);
      decodedSkill = rawSkill === undefined ? undefined : decodeURIComponent(rawSkill);
      decodedFile = rest.map((segment) => decodeURIComponent(segment)).join("/");
    } catch {
      return HttpServerResponse.empty({ status: 404, headers });
    }
    const did = Schema.decodeUnknownOption(Did)(decodedDid);
    if (
      did._tag === "None" ||
      decodedVersionRkey === undefined ||
      decodedVersionRkey === "" ||
      decodedSkill === undefined ||
      decodedFile === ""
    )
      return HttpServerResponse.empty({ status: 404, headers });
    const ifNoneMatch = request.headers["if-none-match"];
    const result = yield* (yield* registry).skillFile(
      did.value,
      decodedVersionRkey,
      decodedSkill,
      decodedFile,
      ifNoneMatch === undefined ? undefined : { ifNoneMatch },
    );
    if (result._tag === "not-modified")
      return HttpServerResponse.empty({ status: 304, headers: { ...headers, etag: result.etag } });
    const contentType = /\.(?:md|mdx)$/iu.test(decodedFile)
      ? "text/markdown; charset=utf-8"
      : "text/plain; charset=utf-8";
    return HttpServerResponse.uint8Array(result.bytes, {
      contentType,
      headers: { ...headers, etag: result.etag },
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.empty({
          status: Schema.is(PackageRegistryError)(error) && error.reason !== "storage" ? 404 : 503,
          headers: { "cache-control": "no-store" },
        }),
      ),
    ),
  ),
);

const xrpcRoutes = Layer.mergeAll(
  xrpc("com.atproto.repo.getRecord", (params, registry) =>
    Effect.gen(function* () {
      const key = recordKeyParams(params);
      const rkey = required(params, "rkey");
      if (key === undefined || rkey === undefined)
        return xrpcError(400, "InvalidRequest", "repo, collection and rkey are required.");
      const record = yield* registry.xrpc.getRecord(key.repo, key.collection, rkey);
      return record === null
        ? xrpcError(400, "RecordNotFound", "Could not locate record.")
        : HttpServerResponse.jsonUnsafe(record);
    }),
  ),
  xrpc("com.atproto.repo.listRecords", (params, registry) =>
    Effect.gen(function* () {
      const key = recordKeyParams(params);
      if (key === undefined)
        return xrpcError(400, "InvalidRequest", "repo and collection are required.");
      const limit = Math.min(100, Math.max(1, Number(params.get("limit") ?? "50") || 50));
      const listed = yield* registry.xrpc.listRecords(
        key.repo,
        key.collection,
        limit,
        required(params, "cursor"),
      );
      return listed === null
        ? xrpcError(400, "RepoNotFound", "Could not find repo.")
        : HttpServerResponse.jsonUnsafe(listed);
    }),
  ),
  xrpc("com.atproto.repo.describeRepo", (params, registry) =>
    Effect.gen(function* () {
      const repo = required(params, "repo");
      if (repo === undefined) return xrpcError(400, "InvalidRequest", "repo is required.");
      const described = yield* registry.xrpc.describeRepo(repo);
      return described === null
        ? xrpcError(400, "RepoNotFound", "Could not find repo.")
        : HttpServerResponse.jsonUnsafe(described);
    }),
  ),
  xrpc("com.atproto.sync.getBlob", (params, registry) =>
    Effect.gen(function* () {
      const did = Schema.decodeUnknownOption(Did)(params.get("did"));
      const cid = required(params, "cid");
      if (did._tag === "None" || cid === undefined)
        return xrpcError(400, "InvalidRequest", "did and cid are required.");
      const blob = yield* registry.xrpc.getBlob(did.value, cid);
      return blob._tag === "None"
        ? xrpcError(400, "BlobNotFound", "Blob not found.")
        : HttpServerResponse.uint8Array(blob.value.bytes, {
            contentType: blobContentType(blob.value.mimeType),
            headers: {
              ...immutable,
              "content-security-policy": "default-src 'none'; sandbox",
              "x-content-type-options": "nosniff",
            },
          });
    }),
  ),
  xrpc("com.atproto.identity.resolveHandle", (params, registry) =>
    Effect.gen(function* () {
      const handle = required(params, "handle");
      if (handle === undefined) return xrpcError(400, "InvalidRequest", "handle is required.");
      const did = yield* registry.resolveHandle(handle.toLowerCase());
      return did === null
        ? xrpcError(400, "HandleNotFound", "Unable to resolve handle.")
        : HttpServerResponse.jsonUnsafe({ did });
    }),
  ),
);

const didDocument = (document: unknown) =>
  HttpServerResponse.jsonUnsafe(document, {
    contentType: "application/did+json",
    headers: { "cache-control": "public, max-age=300" },
  });

const documentRoutes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/publishers/:id/did.json",
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const id = params.id ?? "";
      if (!/^[a-z2-7]{1,64}$/u.test(id)) return HttpServerResponse.empty({ status: 404 });
      return didDocument(yield* (yield* registry).publisherDocument(id));
    }).pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 404 })))),
  ),
  HttpRouter.add(
    "GET",
    "/.well-known/atproto-did",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const host = (request.headers["x-forwarded-host"] ?? request.headers.host ?? "")
        .split(":")[0]
        ?.toLowerCase();
      const did =
        host === undefined || host === ""
          ? null
          : yield* (yield* registry).authoritativeHandle(host);
      return did === null
        ? HttpServerResponse.empty({ status: 404 })
        : HttpServerResponse.text(did, { headers: { "cache-control": "public, max-age=300" } });
    }).pipe(Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 404 })))),
  ),
  HttpRouter.add(
    "GET",
    "/.well-known/did.json",
    Effect.flatMap(registry, (service) => service.serviceDocument).pipe(
      Effect.map(didDocument),
      Effect.catch(() => Effect.succeed(HttpServerResponse.empty({ status: 503 }))),
    ),
  ),
);

const revalidateMiddleware = HttpRouter.middleware((httpApp) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const response = yield* httpApp;
    if (request.method !== "GET" || response.status !== 200) return response;
    const url = new URL(request.url, "http://executor.invalid");
    const pathname = url.pathname;
    if (
      pathname === "/api/registry/explore" &&
      !url.searchParams.has("name") &&
      !url.searchParams.has("handle")
    )
      return HttpServerResponse.setHeader(
        response,
        "cache-control",
        "public, max-age=60, stale-while-revalidate=300",
      );
    if (
      pathname === "/api/registry/explore" ||
      pathname === "/api/registry/resolve" ||
      pathname === "/api/registry/package"
    )
      return HttpServerResponse.setHeader(
        response,
        "cache-control",
        "public, max-age=0, must-revalidate",
      );
    return response;
  }),
).layer;

export const packageRegistryRoutes = Layer.mergeAll(
  HttpApiBuilder.layer(packageRegistryApi).pipe(
    Layer.provide(
      HttpApiBuilder.group(packageRegistryApi, "packageRegistry", (h) =>
        h
          .handle("resolve", ({ query }) =>
            Effect.flatMap(registry, (service) => service.resolve(query, null)),
          )
          .handle("package", ({ query }) =>
            Effect.flatMap(registry, (service) => service.packageView(query.name, null)),
          )
          .handle("explore", ({ query }) => explore(query)),
      ),
    ),
  ),
  HttpRouter.add("GET", catalogReadmePath, catalogReadme),
  previewRoute,
  skillRoute,
  xrpcRoutes,
  documentRoutes,
  HttpRouter.add("OPTIONS", "/xrpc/*", HttpServerResponse.empty({ status: 204 })),
).pipe(
  Layer.provide(revalidateMiddleware),
  Layer.provide(
    HttpRouter.middleware(HttpMiddleware.cors({ allowedMethods: ["GET"], maxAge: 86400 })).layer,
  ),
);
