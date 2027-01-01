import { FilesPrefix } from "@executor-js/apps-host/stores/r2-files";
import { R2Prefixes } from "@executor-js/apps-host/stores/r2";
import { Array, Clock, Effect } from "effect";

interface StoredObject {
  readonly key: string;
  readonly size: number;
  readonly customMetadata?: Readonly<Record<string, string>> | undefined;
}

export interface HostDataBucket {
  readonly get: (key: string) => Promise<
    | (StoredObject & {
        readonly body: ReadableStream;
        readonly checksums: { readonly md5?: ArrayBuffer | undefined };
        readonly text: () => Promise<string>;
      })
    | null
  >;
  readonly put: (
    key: string,
    value: string | ReadableStream,
    options?: {
      readonly md5?: ArrayBuffer;
      readonly customMetadata?: Readonly<Record<string, string>>;
    },
  ) => Promise<{ readonly size: number } | null>;
  readonly delete: (keys: string | Array<string>) => Promise<void>;
  readonly list: (options: {
    readonly prefix: string;
    readonly limit: number;
    readonly include: Array<"customMetadata">;
  }) => Promise<{ readonly objects: ReadonlyArray<StoredObject>; readonly truncated: boolean }>;
}

export interface HostDataBuckets {
  readonly files: HostDataBucket;
  readonly platform: HostDataBucket;
  readonly held: HostDataBucket;
}

const objectsPerTurn = 300;
const turnMs = 20_000;
const atOnce = 6;
const originalKey = "original-key";

const heldFolder = (app: string) => `hosts/${encodeURIComponent(app)}`;
export const hostRestorePointKey = (app: string) => `${heldFolder(app)}/restore-point`;

const partsOf = (app: string, { files, platform }: HostDataBuckets) => [
  { bucket: files, prefix: FilesPrefix(app), held: `${heldFolder(app)}/files/` },
  { bucket: platform, prefix: R2Prefixes.pages(app), held: `${heldFolder(app)}/pages/` },
  { bucket: platform, prefix: R2Prefixes.versions(app), held: `${heldFolder(app)}/versions/` },
];

const sha256 = (text: string) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (digest) => Buffer.from(digest).toString("hex"),
  );

const copy = (
  from: HostDataBucket,
  { key }: StoredObject,
  to: HostDataBucket,
  target: string,
  customMetadata: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const object = yield* Effect.tryPromise(() => from.get(key));
    if (object === null) return yield* Effect.fail("an object went away while it was moved");
    const { md5 } = object.checksums;
    const written = yield* Effect.tryPromise(() =>
      to.put(target, object.body, { customMetadata, ...(md5 === undefined ? {} : { md5 }) }),
    );
    if (written?.size !== object.size)
      return yield* Effect.fail("an object was not copied completely");
  });

// external: an app's file name may already be as long as a key can be, so what is set aside gets a short key and remembers the old one.
const setAside =
  (from: HostDataBucket, held: HostDataBucket, folder: string) => (object: StoredObject) =>
    Effect.flatMap(sha256(object.key), (name) =>
      copy(from, object, held, `${folder}${name}`, {
        ...object.customMetadata,
        [originalKey]: encodeURIComponent(object.key),
      }),
    );

const putBack = (held: HostDataBucket, to: HostDataBucket) => (object: StoredObject) =>
  Effect.gen(function* () {
    const { [originalKey]: key, ...customMetadata } = object.customMetadata ?? {};
    if (key === undefined) return yield* Effect.fail("an object does not say where it was");
    yield* copy(held, object, to, decodeURIComponent(key), customMetadata);
  });

const movedAll = <E>(
  folders: ReadonlyArray<{
    readonly bucket: HostDataBucket;
    readonly prefix: string;
    readonly move: (object: StoredObject) => Effect.Effect<void, E>;
  }>,
) =>
  Effect.gen(function* () {
    const ends = (yield* Clock.currentTimeMillis) + turnMs;
    let budget = objectsPerTurn;
    for (const { bucket, prefix, move } of folders) {
      const page = yield* Effect.tryPromise(() =>
        bucket.list({ prefix, limit: budget, include: ["customMetadata"] }),
      );
      for (const some of Array.chunksOf(page.objects, atOnce)) {
        if ((yield* Clock.currentTimeMillis) > ends) return false;
        yield* Effect.forEach(some, move, { concurrency: atOnce, discard: true });
        yield* Effect.tryPromise(() => bucket.delete(some.map(({ key }) => key)));
      }
      budget -= page.objects.length;
      if (page.truncated || budget <= 0) return false;
    }
    return true;
  });

export const saveRestorePoint = (
  { held }: HostDataBuckets,
  app: string,
  restorePoint: string | null,
) =>
  restorePoint === null
    ? Effect.succeed(false)
    : Effect.as(
        Effect.tryPromise(() => held.put(hostRestorePointKey(app), restorePoint)),
        true,
      );

export const hasRestorePoint = async ({ held }: HostDataBuckets, app: string) =>
  (await (await held.get(hostRestorePointKey(app)))?.text()) !== undefined;

export const holdHostData = (buckets: HostDataBuckets, app: string) =>
  Effect.map(
    movedAll(
      partsOf(app, buckets).map(({ bucket, prefix, held }) => ({
        bucket,
        prefix,
        move: setAside(bucket, buckets.held, held),
      })),
    ),
    (done) => ({ left: !done }),
  );

export const giveBackHostData = (buckets: HostDataBuckets, app: string) =>
  Effect.gen(function* () {
    const point = yield* Effect.tryPromise(() => buckets.held.get(hostRestorePointKey(app)));
    if (point === null) return { left: false };
    const done = yield* movedAll(
      partsOf(app, buckets).map(({ bucket, held }) => ({
        bucket: buckets.held,
        prefix: held,
        move: putBack(buckets.held, bucket),
      })),
    );
    if (!done) return { left: true };
    return { left: false, restorePoint: yield* Effect.tryPromise(() => point.text()) };
  });
