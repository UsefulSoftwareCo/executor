import { pageProgress } from "@executor-js/utils/paging";
import { Effect, Layer, Option, Schema } from "effect";
import {
  KeptBuildSchema,
  PageManifestSchema,
  PageStore,
  PageStoreError,
  keptCandidate,
  manifestOf,
  preferPublic,
  type KeptFile,
  keptContentAddressed,
} from "../node/page-serve.ts";
import {
  KEPT_VERSIONS,
  KeptVersion,
  VersionStore,
  VersionStoreError,
} from "../node/version-store.ts";

export interface R2ObjectLike {
  readonly key: string;
  readonly uploaded: Date;
  readonly size?: number | undefined;
  readonly customMetadata?: Readonly<Record<string, string>> | undefined;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  readonly text: () => Promise<string>;
  readonly arrayBuffer: () => Promise<ArrayBuffer>;
}

export interface R2ListedLike {
  readonly objects: ReadonlyArray<R2ObjectLike>;
  readonly delimitedPrefixes: ReadonlyArray<string>;
  readonly truncated: boolean;
  readonly cursor?: string;
}

export interface R2BucketLike {
  readonly get: (key: string) => Promise<R2ObjectBodyLike | null>;
  readonly head: (key: string) => Promise<R2ObjectLike | null>;
  readonly put: (
    key: string,
    value: string | Uint8Array,
    options?: { readonly customMetadata?: Readonly<Record<string, string>> },
  ) => Promise<unknown>;
  readonly delete: (keys: string | ReadonlyArray<string>) => Promise<void>;
  readonly list: (options: {
    readonly prefix: string;
    readonly delimiter?: string;
    readonly cursor?: string;
    readonly limit?: number;
    readonly include?: Array<"customMetadata">;
  }) => Promise<R2ListedLike>;
}

export interface StoredObject {
  readonly name: string;
  readonly writtenAt: number;
  readonly size?: number | undefined;
}

export interface BuildStoreShape {
  readonly put: (build: string, content: string) => Effect.Effect<void, unknown>;
  readonly get: (build: string) => Effect.Effect<Option.Option<string>, unknown>;
  readonly list: Effect.Effect<ReadonlyArray<StoredObject>, unknown>;
  readonly remove: (name: string) => Effect.Effect<void, unknown>;
  readonly nameOf: (build: string) => string;
}

export interface VendorStoreShape {
  readonly put: (key: string, content: string) => Effect.Effect<void, unknown>;
  readonly get: (key: string) => Effect.Effect<Option.Option<string>, unknown>;
  readonly has: (key: string) => Effect.Effect<boolean, unknown>;
  readonly list: Effect.Effect<ReadonlyArray<StoredObject>, unknown>;
  readonly remove: (name: string) => Effect.Effect<void, unknown>;
  readonly nameOf: (key: string) => string;
}

export const R2Prefixes = {
  builds: "builds/",
  vendor: (organization: string) => `vendor/${encodeURIComponent(organization)}/`,
  pages: (app: string) => `pages/${encodeURIComponent(app)}/`,
  versions: (app: string) => `versions/${encodeURIComponent(app)}/`,
} as const;

const DELETE_BATCH = 1_000;

const listAll = (
  bucket: R2BucketLike,
  prefix: string,
  include?: { readonly customMetadata: true },
) =>
  Effect.gen(function* () {
    const objects: Array<R2ObjectLike> = [];
    const progress = pageProgress("stored files");
    let cursor: string | undefined;
    do {
      const after = cursor;
      const page = yield* Effect.tryPromise(() =>
        bucket.list({
          prefix,
          ...(include === undefined ? {} : { include: ["customMetadata" as const] }),
          ...(after === undefined ? {} : { cursor: after }),
        }),
      );
      objects.push(...page.objects);
      cursor = page.truncated ? page.cursor : undefined;
      yield* progress(cursor);
    } while (cursor !== undefined);
    return objects;
  });

const listPrefixes = (bucket: R2BucketLike, prefix: string) =>
  Effect.gen(function* () {
    const prefixes: Array<string> = [];
    const progress = pageProgress("stored files");
    let cursor: string | undefined;
    do {
      const after = cursor;
      const page = yield* Effect.tryPromise(() =>
        bucket.list({
          prefix,
          delimiter: "/",
          ...(after === undefined ? {} : { cursor: after }),
        }),
      );
      prefixes.push(...page.delimitedPrefixes);
      cursor = page.truncated ? page.cursor : undefined;
      yield* progress(cursor);
    } while (cursor !== undefined);
    return prefixes;
  });

const deleteAll = (bucket: R2BucketLike, keys: ReadonlyArray<string>) =>
  Effect.tryPromise(async () => {
    for (let start = 0; start < keys.length; start += DELETE_BATCH)
      await bucket.delete(keys.slice(start, start + DELETE_BATCH));
  });

const readText = (bucket: R2BucketLike, key: string) =>
  Effect.tryPromise(async () => {
    const object = await bucket.get(key);
    return object === null ? Option.none<string>() : Option.some(await object.text());
  });

const readBytes = (bucket: R2BucketLike, key: string) =>
  Effect.tryPromise(async () => {
    const object = await bucket.get(key);
    return object === null
      ? Option.none<Uint8Array>()
      : Option.some(new Uint8Array(await object.arrayBuffer()));
  });

const write = (bucket: R2BucketLike, key: string, value: string | Uint8Array) =>
  Effect.tryPromise(async () => {
    await bucket.put(key, value);
  });

export const r2BuildStore = (bucket: R2BucketLike): BuildStoreShape => {
  const keyOf = (build: string) => `${R2Prefixes.builds}${encodeURIComponent(build)}.json`;
  return {
    put: (build, content) => write(bucket, keyOf(build), content),
    get: (build) => readText(bucket, keyOf(build)),
    list: Effect.map(listAll(bucket, R2Prefixes.builds), (objects) =>
      objects.map((object) => ({
        name: object.key.slice(R2Prefixes.builds.length),
        writtenAt: object.uploaded.getTime(),
        ...(object.size === undefined ? {} : { size: object.size }),
      })),
    ),
    remove: (name) =>
      name.includes("/")
        ? Effect.fail(new Error(`${name} is not a build's name.`))
        : Effect.tryPromise(async () => {
            await bucket.delete(`${R2Prefixes.builds}${name}`);
          }),
    nameOf: (build) => `${encodeURIComponent(build)}.json`,
  };
};

export class VendorSetDamaged extends Error {
  override readonly name = "VendorSetDamaged";
}

const vendorDigest = (content: string) =>
  Effect.promise(async () =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join(""),
  );

export const r2VendorStore = (bucket: R2BucketLike, organization: string): VendorStoreShape => {
  const prefix = R2Prefixes.vendor(organization);
  const nameOf = (key: string) => `${encodeURIComponent(key)}.json`;
  const get = (key: string) =>
    Effect.gen(function* () {
      const object = yield* Effect.tryPromise(() => bucket.get(`${prefix}${nameOf(key)}`));
      if (object === null) return Option.none<string>();
      const content = yield* Effect.tryPromise(() => object.text());
      const stored = object.customMetadata?.sha256;
      const actual = yield* vendorDigest(content);
      if (stored !== actual)
        return yield* Effect.fail(
          new VendorSetDamaged(
            stored === undefined
              ? `Vendor set ${key} was kept without a digest of its contents, so it is not used.`
              : `Vendor set ${key} no longer matches the digest kept with it (${stored.slice(0, 12)}, now ${actual.slice(0, 12)}), so it is not used.`,
          ),
        );
      return Option.some(content);
    });
  return {
    put: (key, content) =>
      Effect.flatMap(vendorDigest(content), (sha256) =>
        Effect.tryPromise(async () => {
          await bucket.put(`${prefix}${nameOf(key)}`, content, { customMetadata: { sha256 } });
        }),
      ),
    get,
    has: (key) =>
      Effect.map(
        Effect.tryPromise(() => bucket.head(`${prefix}${nameOf(key)}`)),
        (object) => object !== null && object.customMetadata?.sha256 !== undefined,
      ),
    list: Effect.map(listAll(bucket, prefix), (objects) =>
      objects.map((object) => ({
        name: object.key.slice(prefix.length),
        writtenAt: object.uploaded.getTime(),
        ...(object.size === undefined ? {} : { size: object.size }),
      })),
    ),
    remove: (name) =>
      name.includes("/")
        ? Effect.fail(new Error(`${name} is not a vendor set's name.`))
        : Effect.tryPromise(async () => {
            await bucket.delete(`${prefix}${name}`);
          }),
    nameOf,
  };
};

export const platformVendorOwner = "platform";

export class PlatformVendorSetsAreFixed extends Error {
  override readonly name = "PlatformVendorSetsAreFixed";
}

export const r2PlatformVendorStore = (
  bucket: R2BucketLike,
  role: "host" | "publisher",
): VendorStoreShape => {
  const store = r2VendorStore(bucket, platformVendorOwner);
  const fixed = (what: string) =>
    Effect.fail(
      new PlatformVendorSetsAreFixed(
        `The platform's vendor sets are ${what} only by the deploy pipeline, never by an app host.`,
      ),
    );
  return {
    ...store,
    put: role === "publisher" ? store.put : () => fixed("written"),
    list: role === "publisher" ? store.list : Effect.succeed([]),
    remove: () => fixed("removed"),
  };
};

const safeId = /^[\w-]+$/u;

export const pageFilePath = (file: string): string | undefined => {
  if (file === "" || file.startsWith("/") || file.includes("\\") || file.includes("\0"))
    return undefined;
  const segments = file.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..")
    ? file
    : undefined;
};

export const r2PageStore = (bucket: R2BucketLike): Layer.Layer<PageStore> =>
  Layer.succeed(
    PageStore,
    (() => {
      const failed = (message: string) => new PageStoreError({ message });
      const unknown = (cause: unknown) => failed(String(cause));
      const checked = (id: string) =>
        safeId.test(id) ? Effect.succeed(id) : Effect.fail(failed(`${id} is not an id.`));
      const buildPrefix = (app: string, build: string) =>
        Effect.gen(function* () {
          yield* checked(app);
          yield* checked(build);
          return `${R2Prefixes.pages(app)}${build}/`;
        });
      const fileKey = (base: string, file: string) => {
        const path = pageFilePath(file);
        return path === undefined
          ? Effect.fail(failed(`${file} is outside the page.`))
          : Effect.succeed(`${base}files/${path}`);
      };
      const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PageManifestSchema));
      const decodeKept = Schema.decodeUnknownOption(Schema.fromJsonString(KeptBuildSchema));
      return PageStore.of({
        put: (app, build, page) =>
          Effect.gen(function* () {
            const base = yield* buildPrefix(app, build);
            const stale = yield* listAll(bucket, base).pipe(Effect.mapError(unknown));
            const written = yield* Effect.forEach(
              page.files,
              (file) =>
                Effect.gen(function* () {
                  const key = yield* fileKey(base, file.path);
                  const content = yield* file.read.pipe(Effect.mapError(unknown));
                  yield* write(bucket, key, content).pipe(Effect.mapError(unknown));
                  return key;
                }),
              { concurrency: 12 },
            );
            const manifestKey = `${base}manifest.json`;
            yield* write(bucket, manifestKey, JSON.stringify(manifestOf(page))).pipe(
              Effect.mapError(unknown),
            );
            const kept = new Set([...written, manifestKey]);
            yield* deleteAll(
              bucket,
              stale.map((object) => object.key).filter((key) => !kept.has(key)),
            ).pipe(Effect.mapError(unknown));
          }),
        manifest: (app, build) =>
          Effect.gen(function* () {
            const base = yield* buildPrefix(app, build);
            const text = yield* readText(bucket, `${base}manifest.json`).pipe(
              Effect.mapError(unknown),
            );
            if (Option.isNone(text)) return Option.none();
            const manifest = decodeManifest(text.value);
            if (Option.isNone(manifest))
              return yield* failed(`The page of ${build} is unreadable.`);
            return manifest;
          }),
        read: (app, build, file) =>
          Effect.gen(function* () {
            const base = yield* buildPrefix(app, build);
            return yield* readBytes(bucket, yield* fileKey(base, file)).pipe(
              Effect.mapError(unknown),
            );
          }),
        activated: (app, build, record) =>
          Effect.gen(function* () {
            const base = yield* buildPrefix(app, build);
            yield* write(bucket, `${base}activated.json`, JSON.stringify(record)).pipe(
              Effect.mapError(unknown),
            );
          }),
        readKept: (app, file) =>
          Effect.gen(function* () {
            yield* checked(app);
            if (!keptCandidate(file)) return Option.none();
            const builds = yield* listPrefixes(bucket, R2Prefixes.pages(app)).pipe(
              Effect.mapError(unknown),
            );
            const found: Array<KeptFile> = [];
            for (const base of builds) {
              const marker = yield* readText(bucket, `${base}activated.json`).pipe(
                Effect.mapError(unknown),
              );
              if (Option.isNone(marker)) continue;
              const record = decodeKept(marker.value);
              if (Option.isNone(record)) continue;
              const bytes = yield* readBytes(bucket, yield* fileKey(base, file)).pipe(
                Effect.mapError(unknown),
              );
              if (Option.isSome(bytes)) {
                const manifest = yield* readText(bucket, `${base}manifest.json`).pipe(
                  Effect.mapError(unknown),
                );
                found.push({
                  bytes: bytes.value,
                  publicAssets: record.value.publicAssets,
                  contentAddressed: keptContentAddressed(
                    Option.flatMap(manifest, decodeManifest),
                    file,
                  ),
                });
              }
            }
            return preferPublic(found);
          }),
        retain: (app, builds) =>
          Effect.gen(function* () {
            yield* checked(app);
            const prefix = R2Prefixes.pages(app);
            const keep = new Set(builds.map((build) => `${prefix}${build}/`));
            const objects = yield* listAll(bucket, prefix).pipe(Effect.mapError(unknown));
            yield* deleteAll(
              bucket,
              objects
                .map((object) => object.key)
                .filter((key) => {
                  const base = `${key.slice(0, key.indexOf("/", prefix.length) + 1)}`;
                  return !keep.has(base);
                }),
            ).pipe(Effect.mapError(unknown));
          }),
      });
    })(),
  );

export const r2VersionStore = (bucket: R2BucketLike): Layer.Layer<VersionStore> =>
  Layer.succeed(
    VersionStore,
    (() => {
      const failed = (cause: unknown) => new VersionStoreError({ message: String(cause) });
      const checked = (id: string) =>
        safeId.test(id)
          ? Effect.succeed(id)
          : Effect.fail(new VersionStoreError({ message: `${id} is not an id.` }));
      const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(KeptVersion));
      const listedOf = (prefix: string, object: R2ObjectLike) => {
        const id = object.key.slice(prefix.length, -".json".length);
        const owner = object.customMetadata?.owner;
        const createdAt = Number(object.customMetadata?.createdAt);
        const fileCount = Number(object.customMetadata?.fileCount);
        return owner === undefined || !Number.isFinite(createdAt) || !Number.isInteger(fileCount)
          ? Effect.fail(
              new VersionStoreError({
                message: `Version ${id} was kept without its owner, time and file count, so it cannot be listed.`,
              }),
            )
          : Effect.succeed({ id, owner, createdAt, fileCount });
      };
      const list = (app: string) =>
        Effect.gen(function* () {
          yield* checked(app);
          const prefix = R2Prefixes.versions(app);
          const objects = yield* listAll(bucket, prefix, { customMetadata: true }).pipe(
            Effect.mapError(failed),
          );
          const listed = yield* Effect.forEach(
            objects.filter((object) => object.key.endsWith(".json")),
            (object) => listedOf(prefix, object),
          );
          return listed.sort((a, b) => b.createdAt - a.createdAt);
        });
      return VersionStore.of({
        record: (app, version) =>
          Effect.gen(function* () {
            yield* checked(app);
            const id = yield* checked(version.id);
            const prefix = R2Prefixes.versions(app);
            yield* Effect.tryPromise(() =>
              bucket.put(`${prefix}${id}.json`, JSON.stringify(version), {
                customMetadata: {
                  owner: version.owner,
                  createdAt: String(version.createdAt),
                  fileCount: String(version.files.length),
                },
              }),
            ).pipe(Effect.mapError(failed));
            const older = (yield* list(app)).slice(KEPT_VERSIONS);
            yield* deleteAll(
              bucket,
              older.map((old) => `${prefix}${old.id}.json`),
            ).pipe(Effect.mapError(failed));
          }),
        list,
        read: (app, version) =>
          Effect.gen(function* () {
            yield* checked(app);
            const id = yield* checked(version);
            const text = yield* readText(bucket, `${R2Prefixes.versions(app)}${id}.json`).pipe(
              Effect.mapError(failed),
            );
            return Option.isNone(text)
              ? Option.none()
              : Option.some(yield* decode(text.value).pipe(Effect.mapError(failed)));
          }),
        size: (app, version) =>
          Effect.gen(function* () {
            yield* checked(app);
            const id = yield* checked(version);
            const stored = yield* Effect.tryPromise(() =>
              bucket.head(`${R2Prefixes.versions(app)}${id}.json`),
            ).pipe(Effect.mapError(failed));
            return Option.map(Option.fromNullOr(stored), ({ size }) => size ?? Infinity);
          }),
        forget: (app) =>
          Effect.gen(function* () {
            yield* checked(app);
            const objects = yield* listAll(bucket, R2Prefixes.versions(app)).pipe(
              Effect.mapError(failed),
            );
            yield* deleteAll(
              bucket,
              objects.map((object) => object.key),
            ).pipe(Effect.mapError(failed));
          }),
      });
    })(),
  );
