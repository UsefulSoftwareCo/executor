import { Effect, Option } from "effect";
import { makeAppsHost } from "../src/node/host-client.ts";
import { filesUnavailable } from "../src/stores/files-unavailable.ts";
import { PageStore } from "../src/node/page-serve.ts";
import { pageFileOf } from "../src/node/page-build.ts";
import { VersionStore, type KeptVersion } from "../src/node/version-store.ts";
import { platformVendorOwner, storesControlFetch } from "../src/stores/control.ts";
import {
  pageFilePath,
  r2PlatformVendorStore,
  r2BuildStore,
  r2PageStore,
  r2VendorStore,
  r2VersionStore,
  type R2BucketLike,
} from "../src/stores/r2.ts";

const PAGE_SIZE = 2;

const memoryBucket = () => {
  const objects = new Map<
    string,
    {
      readonly bytes: Uint8Array;
      readonly uploaded: Date;
      readonly customMetadata?: Readonly<Record<string, string>> | undefined;
    }
  >();
  let clock = 0;
  let bodyBytesRead = 0;
  const bucket: R2BucketLike = {
    get: async (key) => {
      const found = objects.get(key);
      if (found === undefined) return null;
      return {
        key,
        uploaded: found.uploaded,
        customMetadata: found.customMetadata,
        text: async () => {
          bodyBytesRead += found.bytes.byteLength;
          return new TextDecoder().decode(found.bytes);
        },
        arrayBuffer: async () => {
          bodyBytesRead += found.bytes.byteLength;
          return found.bytes.slice().buffer;
        },
      };
    },
    head: async (key) => {
      const found = objects.get(key);
      return found === undefined
        ? null
        : { key, uploaded: found.uploaded, customMetadata: found.customMetadata };
    },
    put: async (key, value, options) => {
      clock += 1;
      objects.set(key, {
        bytes: typeof value === "string" ? new TextEncoder().encode(value) : value,
        uploaded: new Date(clock * 1000),
        customMetadata: options?.customMetadata,
      });
    },
    delete: async (keys) => {
      for (const key of typeof keys === "string" ? [keys] : keys) objects.delete(key);
    },
    list: async ({ prefix, delimiter, cursor, include }) => {
      const matching = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const entries =
        delimiter === undefined
          ? matching.map((key) => ({ object: key }))
          : [
              ...new Set(
                matching.map((key) => {
                  const rest = key.slice(prefix.length);
                  const cut = rest.indexOf(delimiter);
                  return cut === -1 ? `object:${key}` : `prefix:${prefix}${rest.slice(0, cut + 1)}`;
                }),
              ),
            ].map((entry) =>
              entry.startsWith("prefix:")
                ? { prefix: entry.slice("prefix:".length) }
                : { object: entry.slice("object:".length) },
            );
      const start = cursor === undefined ? 0 : Number(cursor);
      const page = entries.slice(start, start + PAGE_SIZE);
      const truncated = start + PAGE_SIZE < entries.length;
      return {
        objects: page.flatMap((entry) =>
          "object" in entry && entry.object !== undefined
            ? [
                {
                  key: entry.object,
                  uploaded: objects.get(entry.object)?.uploaded ?? new Date(0),
                  size: objects.get(entry.object)?.bytes.byteLength ?? 0,
                  ...(include?.includes("customMetadata") === true
                    ? { customMetadata: objects.get(entry.object)?.customMetadata }
                    : {}),
                },
              ]
            : [],
        ),
        delimitedPrefixes: page.flatMap((entry) =>
          "prefix" in entry && entry.prefix !== undefined ? [entry.prefix] : [],
        ),
        truncated,
        ...(truncated ? { cursor: String(start + PAGE_SIZE) } : {}),
      };
    },
  };
  return {
    bucket,
    keys: () => [...objects.keys()].sort(),
    bodyBytesRead: () => bodyBytesRead,
  };
};

const page = (
  files: ReadonlyArray<readonly [string, string]>,
  contentAddressed: ReadonlyArray<string> = [],
) => ({
  files: files.map(([path, text]) => pageFileOf(path, new TextEncoder().encode(text))),
  menubar: false,
  icon: null,
  warnings: [],
  builtBy: "prebuilt" as const,
  installMs: 0,
  buildMs: 0,
  contentAddressed,
});

const text = (bytes: Option.Option<Uint8Array>) =>
  Option.getOrNull(Option.map(bytes, (value) => new TextDecoder().decode(value)));

const builds = Effect.gen(function* () {
  const { bucket, keys } = memoryBucket();
  const store = r2BuildStore(bucket);
  yield* store.put("bld_one", '{"mainModule":"a.js"}');
  return {
    kept: Option.getOrNull(yield* store.get("bld_one")),
    missing: Option.getOrNull(yield* store.get("bld_two")),
    keys: keys(),
  };
});

const vendorApart = Effect.gen(function* () {
  const { bucket } = memoryBucket();
  const key = "a".repeat(64);
  const first = r2VendorStore(bucket, "org_first");
  const second = r2VendorStore(bucket, "org_second");
  yield* first.put(key, '{"effect.js":"first"}');
  const firstHas = yield* first.has(key);
  const secondHas = yield* second.has(key);
  const secondReads = Option.getOrNull(yield* second.get(key));
  yield* second.put(key, '{"effect.js":"second"}');
  return {
    firstHas,
    secondHas,
    secondReads,
    firstAfterSecondWrote: Option.getOrNull(yield* first.get(key)),
    firstListsOnlyItsOwn:
      JSON.stringify((yield* first.list).map((stored) => stored.name)) ===
      JSON.stringify([first.nameOf(key)]),
  };
});

const vendorListing = Effect.gen(function* () {
  const { bucket, keys } = memoryBucket();
  const vendor = r2VendorStore(bucket, "org_first");
  const names = ["1", "2", "3", "4", "5"].map((digit) => digit.repeat(64));
  for (const name of names) yield* vendor.put(name, "{}");
  const listed = yield* vendor.list;
  const listedAll =
    JSON.stringify(listed.map((stored) => stored.name)) ===
    JSON.stringify(names.map(vendor.nameOf));
  const dated = listed.every((stored) => stored.writtenAt > 0);
  yield* vendor.remove(vendor.nameOf(names[0] ?? ""));
  const left = keys().length;
  const escaped = yield* vendor.remove("../org_second/x.json").pipe(Effect.flip);
  return {
    listedAll,
    dated,
    left,
    escapeRefused: String(escaped).includes("is not a vendor set's name"),
  };
});

const pages = Effect.gen(function* () {
  const { bucket, keys } = memoryBucket();
  return yield* Effect.gen(function* () {
    const store = yield* PageStore;
    yield* store.put(
      "app_one",
      "bld_one",
      page(
        [
          ["index.html", "<p>one</p>"],
          ["assets/a.js", "one"],
          ["assets/b.js", "b"],
        ],
        ["assets/a.js"],
      ),
    );
    yield* store.put("app_one", "bld_two", page([["index.html", "<p>two</p>"]]));
    const keptBeforeActivation = Option.isSome(yield* store.readKept("app_one", "assets/a.js"));
    yield* store.activated("app_one", "bld_one", { publicAssets: false });
    const manifest = yield* store.manifest("app_one", "bld_one");
    const files = Option.getOrNull(Option.map(manifest, (value) => [...value.files].sort()));
    const secondIndex = text(yield* store.read("app_one", "bld_two", "index.html"));
    const keptFile = yield* store.readKept("app_one", "assets/a.js");
    const kept = text(Option.map(keptFile, (file) => file.bytes));
    const keptPublic = Option.getOrNull(Option.map(keptFile, (file) => file.publicAssets));
    const keptDocument = Option.isSome(yield* store.readKept("app_one", "index.html"));
    const keptCaching = {
      builtIn: Option.getOrNull(Option.map(keptFile, (file) => file.contentAddressed)),
      named: Option.getOrNull(
        Option.map(
          yield* store.readKept("app_one", "assets/b.js"),
          (file) => file.contentAddressed,
        ),
      ),
    };
    const otherApp = Option.isSome(yield* store.manifest("app_two", "bld_one"));
    yield* store.retain("app_one", ["bld_two"]);
    return {
      files,
      secondIndex,
      kept,
      keptBeforeActivation,
      keptPublic,
      keptDocument,
      keptCaching,
      otherApp,
      onlyRetainedLeft: keys().every((key) => key.startsWith("pages/app_one/bld_two/")),
      droppedBuildGone: Option.isNone(yield* store.manifest("app_one", "bld_one")),
    };
  }).pipe(Effect.provide(r2PageStore(bucket)));
});

const pageRewritten = Effect.gen(function* () {
  const store = yield* PageStore;
  yield* store.put("app_one", "bld_one", page([["old.js", "old"]]));
  yield* store.put("app_one", "bld_one", page([["index.html", "new"]]));
  return { oldFileGone: Option.isNone(yield* store.read("app_one", "bld_one", "old.js")) };
}).pipe(Effect.provide(r2PageStore(memoryBucket().bucket)));

const pagePaths = Effect.gen(function* () {
  const store = yield* PageStore;
  const refusedPaths = ["../x", "/etc/passwd", "a//b", "a/./b", "a\\b", ""].filter(
    (file) => pageFilePath(file) === undefined,
  );
  const outside = yield* store
    .put("app_one", "bld_one", page([["../../app_two/bld_one/files/index.html", "x"]]))
    .pipe(Effect.flip);
  const notAnId = yield* store.manifest("app_one/../app_two", "bld_one").pipe(Effect.flip);
  return {
    refusedPaths: refusedPaths.length,
    outside: outside.message.includes("is outside the page"),
    notAnId: notAnId.message.includes("is not an id"),
  };
}).pipe(Effect.provide(r2PageStore(memoryBucket().bucket)));

const versions = Effect.gen(function* () {
  const store = yield* VersionStore;
  const version = (id: string, createdAt: number): KeptVersion => ({
    id,
    owner: "org_one",
    build: `bld_${id}`,
    sourceCommit: null,
    createdAt,
    files: [{ path: "index.ts", content: "export default {}" }],
  });
  for (let index = 0; index < 52; index += 1)
    yield* store.record("app_one", version(`v${index}`, index));
  const kept = yield* store.list("app_one");
  const oldest = Option.isNone(yield* store.read("app_one", "v0"));
  const newest = Option.getOrNull(
    Option.map(yield* store.read("app_one", "v51"), (found) => found.build),
  );
  yield* store.forget("app_one");
  return {
    kept: kept.length,
    first: kept[0]?.id ?? null,
    oldestDropped: oldest,
    newest,
    forgotten: (yield* store.list("app_one")).length,
  };
}).pipe(Effect.provide(r2VersionStore(memoryBucket().bucket)));

const VERSION_SOURCE_BYTES = 256 * 1024;

const versionReads = Effect.gen(function* () {
  const { bucket, bodyBytesRead } = memoryBucket();
  const store = r2VersionStore(bucket);
  const version = (index: number): KeptVersion => ({
    id: `v${index}`,
    owner: "org_one",
    build: `bld_v${index}`,
    sourceCommit: null,
    createdAt: index,
    files: [{ path: "index.ts", content: "x".repeat(VERSION_SOURCE_BYTES) }],
  });
  const readByOneRecord = (index: number) =>
    Effect.gen(function* () {
      const before = bodyBytesRead();
      const versions = yield* VersionStore;
      yield* versions.record("app_one", version(index));
      return bodyBytesRead() - before;
    }).pipe(Effect.provide(store));
  for (let index = 0; index < 10; index += 1) yield* readByOneRecord(index);
  const withTenKept = yield* readByOneRecord(10);
  for (let index = 11; index < 50; index += 1) yield* readByOneRecord(index);
  const withFiftyKept = yield* readByOneRecord(50);
  const beforeListing = bodyBytesRead();
  const listed = yield* Effect.gen(function* () {
    const versions = yield* VersionStore;
    return yield* versions.list("app_one");
  }).pipe(Effect.provide(store));
  return {
    withTenKept,
    withFiftyKept,
    listing: {
      bytesRead: bodyBytesRead() - beforeListing,
      kept: listed.length,
      newest: listed[0] ?? null,
    },
  };
});

const control = Effect.gen(function* () {
  const { bucket } = memoryBucket();
  const vendor = r2VendorStore(bucket, platformVendorOwner);
  const answer = storesControlFetch({ builds: r2BuildStore(bucket), vendor });
  const status = (path: string, init?: RequestInit) =>
    Effect.promise(() => answer(new Request(`https://control.internal${path}`, init))).pipe(
      Effect.map((response) => response.status),
    );
  const key = "b".repeat(64);
  const other = "c".repeat(64);
  yield* r2BuildStore(bucket).put("bld_one", '{"mainModule":"a.js"}');
  yield* vendor.put(key, '{"m":"platform"}');
  yield* r2VendorStore(bucket, "org_first").put(other, '{"m":"organisation"}');
  return {
    buildRead: yield* status("/builds/bld_one"),
    buildMissing: yield* status("/builds/bld_two"),
    buildWrite: yield* status("/builds/bld_one", { method: "PUT", body: "{}" }),
    vendorWrite: yield* status(`/vendor/${key}`, { method: "PUT", body: '{"m":"app"}' }),
    vendorHead: yield* status(`/vendor/${key}`, { method: "HEAD" }),
    vendorOrganisationSet: yield* status(`/vendor/${other}`, { method: "HEAD" }),
    vendorBadKey: yield* status("/vendor/not-a-key"),
    vendorRead: yield* Effect.promise(() =>
      answer(new Request(`https://control.internal/vendor/${key}`)).then((response) =>
        response.text(),
      ),
    ),
  };
});

const platformSets = Effect.gen(function* () {
  const { bucket, keys } = memoryBucket();
  const key = "d".repeat(64);
  const publisher = r2PlatformVendorStore(bucket, "publisher");
  const host = r2PlatformVendorStore(bucket, "host");
  yield* publisher.put(key, '{"m":"published"}');
  const hostWrite = yield* host.put("e".repeat(64), "{}").pipe(Effect.flip);
  const hostRemove = yield* host.remove(host.nameOf(key)).pipe(Effect.flip);
  const publisherRemove = yield* publisher.remove(publisher.nameOf(key)).pipe(Effect.flip);
  const appsHost = makeAppsHost(
    {
      origin: "http://apps-host.invalid",
      secret: "unused",
      send: () => Promise.reject(new Error("no host in this test")),
      socket: () => {
        throw new Error("no host in this test");
      },
    },
    { builds: r2BuildStore(bucket), vendor: host, files: filesUnavailable("this test") },
  );
  yield* r2BuildStore(bucket).put("bld_retired", '{"mainModule":"retired.js"}');
  const buildsRetired = yield* appsHost.pruneBuilds([], 0);
  const pruned = yield* appsHost.pruneVendor([]);
  return {
    buildsRetired,
    pruned,
    hostReads: Option.getOrNull(yield* host.get(key)),
    hostListsNothingToPrune: (yield* host.list).length,
    publisherLists: (yield* publisher.list).length,
    hostWriteRefused: hostWrite instanceof Error ? hostWrite.name : String(hostWrite),
    hostRemoveRefused: hostRemove instanceof Error ? hostRemove.name : String(hostRemove),
    publisherRemoveRefused:
      publisherRemove instanceof Error ? publisherRemove.name : String(publisherRemove),
    left: keys(),
  };
});

const observed = await Effect.runPromise(
  Effect.all({
    builds,
    vendorApart,
    vendorListing,
    pages,
    pageRewritten,
    pagePaths,
    versions,
    versionReads,
    control,
    platformSets,
  }),
);
console.log(JSON.stringify(observed));
