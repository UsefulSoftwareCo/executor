import { createHash } from "node:crypto";
import {
  Clock,
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ProductId, ProductKey } from "../contracts/products.ts";
import {
  CreatedUpload,
  ListedObjects,
  UploadedPart,
  objectKey,
  productOidcAudience,
  productStoreOrigin,
  productRefreshDays,
  productStoreLimits,
  storePrefixes,
  type ObjectKey,
} from "../contracts/product-store.ts";
import { ProductStore, StoredProduct, StoreFailed } from "../contracts/store.ts";
import { forgeIdToken } from "./forge.ts";

const StoredJson = Schema.fromJsonString(StoredProduct);
const SourceFilesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

class Transient extends Schema.TaggedError<Transient>()("Transient", { reason: Schema.String }) {}
class Refused extends Schema.TaggedError<Refused>()("Refused", {
  status: Schema.Number,
  reason: Schema.String,
}) {}

const transientStatuses = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

export const productEntry = (id: ProductId, key: ProductKey, file: string) =>
  objectKey(`${storePrefixes.products}${id}/${key}/${file}`);

const latestEntry = (id: ProductId) => objectKey(`${storePrefixes.latest}${id}`);

const tarCommand = () =>
  process.platform === "win32"
    ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\tar.exe`
    : "tar";

const tarCreateArgs = (archive: string, directory: string) =>
  process.platform === "darwin"
    ? ["--no-mac-metadata", "--no-xattrs", "-cf", archive, "-C", directory, "."]
    : ["-cf", archive, "-C", directory, "."];

export interface RemoteClient {
  readonly origin: string;
  readonly retries: () => ReadonlyArray<string>;
  readonly getText: (key: ObjectKey) => Effect.Effect<Option.Option<string>, StoreFailed>;
  readonly putText: (
    key: ObjectKey,
    text: string,
    options?: { readonly createOnly?: boolean },
  ) => Effect.Effect<"stored" | "exists", StoreFailed>;
  readonly remove: (key: ObjectKey) => Effect.Effect<void, StoreFailed>;
  readonly list: (prefix: string) => Effect.Effect<ListedObjects["keys"], StoreFailed>;
  readonly upload: (key: ObjectKey, file: string) => Effect.Effect<void, StoreFailed>;
  readonly download: (key: ObjectKey, file: string) => Effect.Effect<boolean, StoreFailed>;
}

export const remoteClient = Effect.gen(function* () {
  const origin = productStoreOrigin;
  const raw = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;
  const cloudflare = yield* Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(Config.option);
  const retried: Array<string> = [];
  let minted: { readonly header: string; readonly at: number } | undefined;

  const authorization = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (minted !== undefined && now - minted.at < 4 * 60 * 1000) return minted.header;
    const oidc = yield* forgeIdToken(productOidcAudience).pipe(
      Effect.mapError((error) => new Refused({ status: 401, reason: error.message })),
    );
    if (Option.isSome(oidc)) {
      minted = { header: `Bearer ${Redacted.value(oidc.value)}`, at: now };
      return minted.header;
    }
    if (Option.isSome(cloudflare)) return `Cloudflare ${Redacted.value(cloudflare.value)}`;
    return yield* new Refused({
      status: 401,
      reason:
        "No credential for the product store: run inside a CI job that can mint an OIDC token, or set CLOUDFLARE_API_TOKEN (for example through agent-vault run)",
    });
  });

  const send = <A>(
    operation: string,
    request: HttpClientRequest.HttpClientRequest,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, unknown>,
    seconds: number = productStoreLimits.smallRequestSeconds,
  ): Effect.Effect<A | undefined, Refused> => {
    const attempt = Effect.gen(function* () {
      const header = yield* authorization;
      const response = yield* raw
        .execute(HttpClientRequest.setHeader(request, "authorization", header))
        .pipe(Effect.mapError((error) => new Transient({ reason: `no answer (${error.reason})` })));
      if (response.status === 404) {
        yield* response.arrayBuffer.pipe(Effect.ignore);
        return undefined;
      }
      if (transientStatuses.has(response.status)) {
        yield* response.arrayBuffer.pipe(Effect.ignore);
        return yield* new Transient({ reason: `HTTP ${response.status}` });
      }
      if (response.status >= 300) {
        const body = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        return yield* new Refused({ status: response.status, reason: body.slice(0, 400) });
      }
      return yield* read(response).pipe(
        Effect.mapError(
          (error) => new Transient({ reason: `reading the answer failed: ${error}` }),
        ),
      );
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(seconds),
        orElse: () => Effect.fail(new Transient({ reason: `no answer within ${seconds} s` })),
      }),
    );
    const loop = (number: number): Effect.Effect<A | undefined, Refused> =>
      attempt.pipe(
        Effect.catchTag("Transient", (transient) => {
          if (number >= productStoreLimits.attempts)
            return Effect.fail(
              new Refused({
                status: 0,
                reason: `${operation}: ${transient.reason} on all ${number} attempts`,
              }),
            );
          const wait = 2 ** number;
          const line = `${operation}: ${transient.reason}; attempt ${number + 1} of ${productStoreLimits.attempts} in ${wait} s`;
          retried.push(line);
          return Console.log(`retry   ${line}`).pipe(
            Effect.andThen(Effect.sleep(Duration.seconds(wait))),
            Effect.andThen(loop(number + 1)),
          );
        }),
      );
    return loop(1);
  };

  const failed = (operation: StoreFailed["operation"], product: string) => (error: unknown) =>
    new StoreFailed({
      operation,
      product,
      reason: error instanceof Refused ? `${error.status}: ${error.reason}` : String(error),
    });

  const url = (area: "o" | "mpu", key: ObjectKey, suffix = "") =>
    `${origin}/${area}/${key}${suffix}`;

  const getText: RemoteClient["getText"] = (key) =>
    send(`read ${key}`, HttpClientRequest.get(url("o", key)), (response) => response.text).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError(failed("lookup", key)),
    );

  const putText: RemoteClient["putText"] = (key, text, options = {}) =>
    send(
      `write ${key}`,
      HttpClientRequest.put(url("o", key)).pipe(
        HttpClientRequest.bodyText(text, "application/json"),
        options.createOnly === true ? HttpClientRequest.setHeader("if-none-match", "*") : (r) => r,
      ),
      (response) => response.arrayBuffer,
    ).pipe(
      Effect.as("stored" as const),
      Effect.catchIf(
        (error): error is Refused => error instanceof Refused && error.status === 409,
        () => Effect.succeed("exists" as const),
      ),
      Effect.mapError(failed("put", key)),
    );

  const remove: RemoteClient["remove"] = (key) =>
    send(`delete ${key}`, HttpClientRequest.delete(url("o", key)), (r) => r.arrayBuffer).pipe(
      Effect.asVoid,
      Effect.mapError(failed("put", key)),
    );

  const list: RemoteClient["list"] = (prefix) =>
    Effect.gen(function* () {
      const keys: Array<ListedObjects["keys"][number]> = [];
      let cursor: string | undefined;
      do {
        const page = yield* send(
          `list ${prefix}`,
          HttpClientRequest.get(`${origin}/list`).pipe(
            HttpClientRequest.setUrlParam("prefix", prefix),
            cursor === undefined ? (r) => r : HttpClientRequest.setUrlParam("cursor", cursor),
          ),
          (response) =>
            response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ListedObjects))),
        );
        if (page === undefined) break;
        keys.push(...page.keys);
        cursor = page.cursor;
      } while (cursor !== undefined);
      return keys;
    }).pipe(Effect.mapError(failed("history", prefix)));

  const slice = (file: string, offset: number, length: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs.open(file, { flag: "r" });
        const bytes = new Uint8Array(length);
        let at = 0;
        while (at < length) {
          const read = yield* handle.read(bytes.subarray(at), { position: BigInt(offset + at) });
          if (read === 0)
            return yield* Effect.fail(`${file} ended at ${offset + at}, before ${offset + length}`);
          at += read;
        }
        return bytes;
      }),
    );

  const upload: RemoteClient["upload"] = (key, file) =>
    Effect.gen(function* () {
      const size = Number((yield* fs.stat(file)).size);
      if (size <= productStoreLimits.maxSmallObjectBytes) {
        const bytes = yield* slice(file, 0, size);
        yield* send(
          `upload ${key}`,
          HttpClientRequest.put(url("o", key)).pipe(
            HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream"),
          ),
          (response) => response.arrayBuffer,
          productStoreLimits.requestSeconds,
        );
        return;
      }
      const created = yield* send(
        `start upload ${key}`,
        HttpClientRequest.post(url("mpu", key)),
        (response) => response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(CreatedUpload))),
      );
      if (created === undefined) return yield* new Refused({ status: 404, reason: "no upload id" });
      const count = Math.ceil(size / productStoreLimits.partBytes);
      const parts = yield* Effect.forEach(
        Array.from({ length: count }, (_, index) => index),
        (index) =>
          Effect.gen(function* () {
            const offset = index * productStoreLimits.partBytes;
            const length = Math.min(productStoreLimits.partBytes, size - offset);
            const bytes = yield* slice(file, offset, length);
            const part = yield* send(
              `upload ${key} part ${index + 1} of ${count}`,
              HttpClientRequest.put(url("mpu", key)).pipe(
                HttpClientRequest.setUrlParam("upload", created.uploadId),
                HttpClientRequest.setUrlParam("part", String(index + 1)),
                HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream"),
              ),
              (response) =>
                response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(UploadedPart))),
              productStoreLimits.requestSeconds,
            );
            if (part === undefined)
              return yield* new Refused({ status: 404, reason: `part ${index + 1} vanished` });
            return part;
          }),
        { concurrency: 4 },
      );
      yield* send(
        `complete upload ${key}`,
        HttpClientRequest.post(url("mpu", key, "/complete")).pipe(
          HttpClientRequest.setUrlParam("upload", created.uploadId),
          HttpClientRequest.bodyText(JSON.stringify({ parts }), "application/json"),
        ),
        (response) => response.arrayBuffer,
        productStoreLimits.requestSeconds,
      );
    }).pipe(Effect.mapError(failed("put", key)));

  const sizeOf = (key: ObjectKey) =>
    send(`size of ${key}`, HttpClientRequest.head(url("o", key)), (response) =>
      Effect.succeed(Number(response.headers["content-length"] ?? "-1")),
    );

  const download: RemoteClient["download"] = (key, file) =>
    Effect.gen(function* () {
      const size = yield* sizeOf(key);
      if (size === undefined) return false;
      if (size < 0)
        return yield* new Refused({ status: 0, reason: `${key} answered without a size` });
      yield* fs.remove(file, { force: true });
      yield* fs.writeFile(file, new Uint8Array());
      yield* fs.truncate(file, size);
      const count = Math.max(1, Math.ceil(size / productStoreLimits.partBytes));
      yield* Effect.forEach(
        Array.from({ length: count }, (_, index) => index),
        (index) =>
          Effect.gen(function* () {
            const start = index * productStoreLimits.partBytes;
            const end = Math.min(size, start + productStoreLimits.partBytes) - 1;
            if (end < start) return;
            const part = yield* send(
              `download ${key} part ${index + 1} of ${count}`,
              HttpClientRequest.get(url("o", key)).pipe(
                HttpClientRequest.setHeader("range", `bytes=${start}-${end}`),
              ),
              (response) =>
                response.arrayBuffer.pipe(
                  Effect.flatMap((buffer) =>
                    buffer.byteLength === end - start + 1
                      ? Effect.succeed(new Uint8Array(buffer))
                      : Effect.fail(`received ${buffer.byteLength} of ${end - start + 1} bytes`),
                  ),
                ),
              productStoreLimits.requestSeconds,
            );
            if (part === undefined)
              return yield* new Refused({
                status: 404,
                reason: `${key} vanished while downloading`,
              });
            yield* Effect.scoped(
              Effect.gen(function* () {
                const handle = yield* fs.open(file, { flag: "r+" });
                yield* handle.seek(BigInt(start), "start");
                yield* handle.writeAll(part);
              }),
            );
          }),
        { concurrency: 4 },
      );
      return true;
    }).pipe(Effect.mapError(failed("fetch", key)));

  return {
    origin,
    retries: () => [...retried],
    getText,
    putText,
    remove,
    list,
    upload,
    download,
  } satisfies RemoteClient;
});

const digestFile = (fs: FileSystem.FileSystem, file: string) =>
  Effect.gen(function* () {
    const hash = createHash("sha256");
    let bytes = 0;
    yield* fs.stream(file, { chunkSize: 4 * 1024 * 1024 }).pipe(
      Stream.runForEach((chunk) =>
        Effect.sync(() => {
          hash.update(chunk);
          bytes += chunk.byteLength;
        }),
      ),
    );
    return { bytes, sha256: hash.digest("hex") };
  });

const ageDays = (storedAt: string, now: number) => (now - Date.parse(storedAt)) / 86_400_000;

export const remoteStore = Layer.effect(
  ProductStore,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const client = yield* remoteClient;
    const origin = productStoreOrigin;
    const tar = (args: ReadonlyArray<string>, product: string, operation: "put" | "fetch") =>
      processes
        .exitCode(
          ChildProcess.make(tarCommand(), args, {
            env: { COPYFILE_DISABLE: "1" },
            extendEnv: true,
            stdout: "inherit",
            stderr: "inherit",
          }),
        )
        .pipe(
          Effect.mapError(
            (error) => new StoreFailed({ operation, product, reason: `tar: ${error.message}` }),
          ),
          Effect.flatMap((code) =>
            code === 0
              ? Effect.void
              : Effect.fail(
                  new StoreFailed({
                    operation,
                    product,
                    reason: `tar ${args[0]} exited ${code}`,
                  }),
                ),
          ),
        );
    const readRecord = (id: ProductId, key: ProductKey) =>
      client.getText(productEntry(id, key, "record.json")).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(Option.none<StoredProduct>()),
            onSome: (text) =>
              Schema.decodeUnknownEffect(StoredJson)(text).pipe(
                Effect.map(Option.some),
                Effect.mapError(
                  (error) =>
                    new StoreFailed({ operation: "lookup", product: id, reason: String(error) }),
                ),
              ),
          }),
        ),
      );
    const scratch = (prefix: string) =>
      fs
        .makeTempDirectoryScoped({ prefix })
        .pipe(
          Effect.mapError(
            (error) =>
              new StoreFailed({ operation: "put", product: prefix, reason: error.message }),
          ),
        );
    return ProductStore.of({
      describe: `product store ${origin}`,
      retries: Effect.sync(() => client.retries()),
      lookup: (id, key) =>
        Effect.gen(function* () {
          const found = yield* readRecord(id, key);
          if (Option.isNone(found) || found.value.archive === undefined)
            return Option.none<StoredProduct>();
          const now = yield* Clock.currentTimeMillis;
          return ageDays(found.value.storedAt, now) > productRefreshDays
            ? Option.none<StoredProduct>()
            : found;
        }),
      latest: (id) =>
        client.getText(latestEntry(id)).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed(Option.none<StoredProduct>()),
              onSome: (key) =>
                readRecord(id, Schema.decodeUnknownSync(StoredProduct.fields.key)(key.trim())),
            }),
          ),
          Effect.mapError((error) => new StoreFailed({ ...error, operation: "history" })),
        ),
      sourceFiles: (id, key) =>
        client.getText(productEntry(id, key, "sources.json")).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.succeed({}),
              onSome: (text) =>
                Schema.decodeUnknownEffect(SourceFilesJson)(text).pipe(
                  Effect.mapError(
                    (error) =>
                      new StoreFailed({
                        operation: "history",
                        product: id,
                        reason: String(error),
                      }),
                  ),
                ),
            }),
          ),
        ),
      fetch: (id, key, destination) =>
        Effect.scoped(
          Effect.gen(function* () {
            const work = yield* scratch("executor-store-fetch-");
            const archive = path.join(work, "files.tar");
            const record = yield* readRecord(id, key);
            const expected = Option.isSome(record) ? record.value.archive : undefined;
            if (expected === undefined)
              return yield* new StoreFailed({
                operation: "fetch",
                product: id,
                reason: `${key} has no archive digest to check a download against`,
              });
            let found = false;
            for (let attempt = 1; attempt <= 2; attempt += 1) {
              found = yield* client.download(productEntry(id, key, "files.tar"), archive);
              if (!found) break;
              const received = yield* digestFile(fs, archive).pipe(
                Effect.mapError(
                  (error) =>
                    new StoreFailed({ operation: "fetch", product: id, reason: error.message }),
                ),
              );
              if (received.sha256 === expected.sha256 && received.bytes === expected.bytes) break;
              if (attempt === 2)
                return yield* new StoreFailed({
                  operation: "fetch",
                  product: id,
                  reason: `the download of ${key} does not match its recorded digest twice (${received.bytes} bytes, ${received.sha256})`,
                });
              yield* Console.log(
                `retry   ${id} ${key.slice(0, 12)}: the download did not match its digest; fetching it again`,
              );
            }
            if (!found)
              return yield* new StoreFailed({
                operation: "fetch",
                product: id,
                reason: `${key} has a record but no files in ${origin}`,
              });
            yield* fs
              .remove(destination, { recursive: true, force: true })
              .pipe(Effect.andThen(fs.makeDirectory(destination, { recursive: true })))
              .pipe(
                Effect.mapError(
                  (error) =>
                    new StoreFailed({ operation: "fetch", product: id, reason: error.message }),
                ),
              );
            yield* tar(["-xf", archive, "-C", destination], id, "fetch");
          }),
        ),
      put: (record, directory, sourceFiles) =>
        Effect.scoped(
          Effect.gen(function* () {
            const existing = yield* readRecord(record.id, record.key);
            const now = yield* Clock.currentTimeMillis;
            if (
              Option.isSome(existing) &&
              existing.value.archive !== undefined &&
              ageDays(existing.value.storedAt, now) <= productRefreshDays
            )
              return existing.value;
            const work = yield* scratch("executor-store-put-");
            const archive = path.join(work, "files.tar");
            yield* tar(tarCreateArgs(archive, directory), record.id, "put");
            const digest = yield* digestFile(fs, archive).pipe(
              Effect.mapError(
                (error) =>
                  new StoreFailed({
                    operation: "put",
                    product: record.id,
                    reason: error.message,
                  }),
              ),
            );
            yield* client.upload(productEntry(record.id, record.key, "files.tar"), archive);
            yield* client.putText(
              productEntry(record.id, record.key, "sources.json"),
              JSON.stringify(sourceFiles),
            );
            yield* client.putText(
              productEntry(record.id, record.key, "record.json"),
              Schema.encodeSync(StoredJson)({ ...record, archive: digest }),
            );
            yield* client.putText(latestEntry(record.id), record.key);
            return { ...record, archive: digest };
          }),
        ),
    });
  }),
);

export const remoteStoreLayer = remoteStore.pipe(Layer.provide(FetchHttpClient.layer));
