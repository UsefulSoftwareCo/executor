import { ByteSize, Effect, FileSystem, Option, PlatformError, Sink, Stream } from "effect";
import type { BuildStore, StoredObject, VendorStore } from "./host-client.ts";

export interface DiskService {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
}

const segments = (path: string) => path.split("/").filter((part) => part !== "");

const addressOf = (path: string, directory = false) =>
  `http://disk/${segments(path).map(encodeURIComponent).join("/")}${directory ? "/" : ""}`;

const failure = (method: string, path: string, status: number, cause?: unknown) =>
  PlatformError.systemError({
    _tag: status === 404 ? "NotFound" : status === 403 ? "PermissionDenied" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor: path,
    description: `The disk service answered ${status}`,
    cause,
  });

const call = (
  disk: DiskService,
  method: string,
  path: string,
  init: RequestInit & { readonly directory?: boolean } = {},
) =>
  Effect.tryPromise({
    try: () => disk.fetch(addressOf(path, init.directory), init),
    catch: (cause) => failure(method, path, 0, cause),
  });

const fileInfo = (type: FileSystem.File.Type, size: number, modified: Date | undefined) =>
  ({
    type,
    mtime: Option.fromUndefinedOr(modified),
    atime: Option.none(),
    birthtime: Option.none(),
    dev: 0n,
    ino: Option.none(),
    mode: 0o600,
    nlink: Option.none(),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    size: ByteSize.bytes(size),
    blksize: Option.none(),
    blocks: Option.none(),
  }) satisfies FileSystem.File.Info;

const KEEP = ".keep";

export const diskServiceFileSystem = (disk: DiskService): FileSystem.FileSystem => {
  const listing = (path: string) =>
    call(disk, "readDirectory", path, { method: "GET", directory: true }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.tryPromise({
              try: () =>
                response.json() as Promise<
                  ReadonlyArray<{ readonly name: string; readonly type: string }>
                >,
              catch: (cause) => failure("readDirectory", path, response.status, cause),
            })
          : Effect.fail(failure("readDirectory", path, response.status)),
      ),
    );
  const stat = (path: string) =>
    Effect.gen(function* () {
      if (segments(path).length === 0) return fileInfo("Directory", 0, undefined);
      const directory = yield* call(disk, "stat", path, { method: "GET", directory: true });
      if (directory.ok && directory.headers.get("content-type") === "application/json") {
        yield* Effect.promise(() => directory.body?.cancel() ?? Promise.resolve());
        return fileInfo("Directory", 0, undefined);
      }
      yield* Effect.promise(() => directory.body?.cancel() ?? Promise.resolve());
      const head = yield* call(disk, "stat", path, { method: "HEAD" });
      if (!head.ok) return yield* Effect.fail(failure("stat", path, head.status));
      const modified = head.headers.get("last-modified");
      return fileInfo(
        "File",
        Number(head.headers.get("content-length") ?? "0"),
        modified === null ? undefined : new Date(modified),
      );
    });
  const exists = (path: string) =>
    stat(path).pipe(
      Effect.as(true),
      Effect.catchTag("PlatformError", (error) =>
        error.reason._tag === "NotFound" ? Effect.succeed(false) : Effect.fail(error),
      ),
    );
  const readFile = (path: string) =>
    call(disk, "readFile", path, { method: "GET" }).pipe(
      Effect.flatMap((response) =>
        response.ok
          ? Effect.tryPromise({
              try: async () => new Uint8Array(await response.arrayBuffer()),
              catch: (cause) => failure("readFile", path, response.status, cause),
            })
          : Effect.fail(failure("readFile", path, response.status)),
      ),
    );
  const writeFile = (path: string, data: Uint8Array) =>
    call(disk, "writeFile", path, { method: "PUT", body: data as BodyInit }).pipe(
      Effect.flatMap((response) =>
        response.ok ? Effect.void : Effect.fail(failure("writeFile", path, response.status)),
      ),
    );
  const remove = (path: string, force = false) =>
    Effect.gen(function* () {
      const found = yield* stat(path).pipe(
        Effect.map(Option.some),
        Effect.catchTag("PlatformError", (error) =>
          force && error.reason._tag === "NotFound"
            ? Effect.succeed(Option.none<FileSystem.File.Info>())
            : Effect.fail(error),
        ),
      );
      if (Option.isNone(found)) return;
      const info = found.value;
      const response = yield* call(disk, "remove", path, {
        method: "DELETE",
        directory: info.type === "Directory",
      });
      if (!response.ok && response.status !== 404)
        return yield* Effect.fail(failure("remove", path, response.status));
    });
  const names = (path: string) =>
    Effect.map(listing(path), (entries) =>
      entries.map((entry) => entry.name).filter((name) => name !== KEEP),
    );
  const copy = (from: string, to: string): Effect.Effect<void, PlatformError.PlatformError> =>
    Effect.gen(function* () {
      const info = yield* stat(from);
      if (info.type === "File")
        return yield* Effect.flatMap(readFile(from), (data) => writeFile(to, data));
      yield* writeFile(`${to}/${KEEP}`, new Uint8Array());
      for (const name of yield* names(from)) yield* copy(`${from}/${name}`, `${to}/${name}`);
    });
  const join = (chunks: ReadonlyArray<Uint8Array>) => {
    const joined = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    return joined;
  };
  const sink = (path: string, options?: { readonly flag?: FileSystem.OpenFlag | undefined }) =>
    Sink.reduce(
      (): Array<Uint8Array> => [],
      (chunks, chunk: Uint8Array) => {
        chunks.push(chunk);
        return chunks;
      },
    ).pipe(
      Sink.mapEffect((chunks) =>
        Effect.gen(function* () {
          const before =
            options?.flag?.startsWith("a") === true && (yield* exists(path))
              ? [yield* readFile(path)]
              : [];
          yield* writeFile(path, join([...before, ...chunks]));
        }),
      ),
    );
  const stream = (
    path: string,
    options?: {
      readonly bytesToRead?: ByteSize.Input | undefined;
      readonly offset?: ByteSize.Input | undefined;
    },
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const start = options?.offset === undefined ? 0n : ByteSize.fromInputUnsafe(options.offset);
        const length =
          options?.bytesToRead === undefined
            ? undefined
            : ByteSize.fromInputUnsafe(options.bytesToRead);
        const range =
          start === 0n && length === undefined
            ? undefined
            : `bytes=${start}-${length === undefined ? "" : start + length - 1n}`;
        const response = yield* call(disk, "stream", path, {
          method: "GET",
          ...(range === undefined ? {} : { headers: { range } }),
        });
        if (!response.ok || response.body === null)
          return yield* Effect.fail(failure("stream", path, response.status));
        const body = response.body;
        return Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => failure("stream", path, 0, cause),
        });
      }),
    );
  return FileSystem.makeNoop({
    readFileString: (path) => Effect.map(readFile(path), (data) => new TextDecoder().decode(data)),
    writeFileString: (path, data) => writeFile(path, new TextEncoder().encode(data)),
    sink,
    stream,
    exists,
    stat,
    readFile,
    writeFile,
    remove: (path, options) => remove(path, options?.force === true),
    copy: (from, to) => copy(from, to),
    copyFile: (from, to) => Effect.flatMap(readFile(from), (data) => writeFile(to, data)),
    rename: (from, to) => Effect.andThen(copy(from, to), remove(from)),
    realPath: (path) => Effect.succeed(path),
    makeDirectory: (path) => writeFile(`${path}/${KEEP}`, new Uint8Array()),
    readDirectory: (path) => names(path),
  });
};

export const diskServiceStores = (
  builds: DiskService,
  vendor: DiskService,
): { readonly builds: BuildStore; readonly vendor: VendorStore } => {
  const nameOf = (key: string) => `${encodeURIComponent(key)}.json`;
  const text = (disk: DiskService, name: string) =>
    Effect.tryPromise(async () => {
      const response = await disk.fetch(addressOf(name));
      return response.ok ? Option.some(await response.text()) : Option.none<string>();
    });
  const put = (disk: DiskService, name: string, content: string) =>
    Effect.tryPromise(async () => {
      const response = await disk.fetch(addressOf(name), { method: "PUT", body: content });
      if (!response.ok) throw new Error(`The disk service answered ${response.status}`);
    });
  const listed = (disk: DiskService) =>
    Effect.tryPromise(async () => {
      const response = await disk.fetch("http://disk/");
      const entries = (await response.json()) as ReadonlyArray<{ readonly name: string }>;
      const now = Date.now();
      return await Promise.all(
        entries.map(async (entry): Promise<StoredObject> => {
          const head = await disk.fetch(addressOf(entry.name), { method: "HEAD" });
          const modified = head.headers.get("last-modified");
          const length = head.headers.get("content-length");
          return {
            name: entry.name,
            writtenAt: modified === null ? now : Date.parse(modified),
            ...(length === null ? {} : { size: Number(length) }),
          };
        }),
      );
    });
  const removed = (disk: DiskService, name: string) =>
    Effect.tryPromise(async () => {
      await disk.fetch(addressOf(name), { method: "DELETE" });
    });
  return {
    builds: {
      put: (build, content) => put(builds, nameOf(build), content),
      get: (build) => text(builds, nameOf(build)),
      list: listed(builds),
      remove: (name) => removed(builds, name),
      nameOf,
    },
    vendor: {
      put: (key, content) => put(vendor, nameOf(key), content),
      get: (key) => text(vendor, nameOf(key)),
      has: (key) =>
        Effect.tryPromise(
          async () => (await vendor.fetch(addressOf(nameOf(key)), { method: "HEAD" })).ok,
        ),
      list: listed(vendor),
      remove: (name) => removed(vendor, name),
      nameOf,
    },
  };
};
