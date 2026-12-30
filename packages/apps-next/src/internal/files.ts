/**
 * Effect's `FileSystem`, over the host's `files` capability. The same limited
 * set on every host: read, write, stream, sink, stat, list, copy, rename,
 * remove, and temporary directories (under `/.tmp`). Calls that make no sense
 * for object storage fail with a clear error.
 *
 * `stream` and `sink` never hold a whole file: bytes pass to and from the host
 * as a `ReadableStream`. `readFile` reads through the same stream, and a
 * `writeFile` larger than {@link STREAMED_WRITE_BYTES} is sent as one, because
 * workerd refuses an RPC value over 32 MiB. They are what Effect's multipart parser
 * (`makeTempDirectoryScoped`, `sink`) and `HttpServerResponse.file` (`stat`,
 * `stream`) call, so uploads and downloads stream.
 */
import {
  ByteSize,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Sink,
  Stream,
} from "effect";
import { Etag, HttpPlatform } from "effect/http";
import type { ContractError, FileInfo, HostFiles, Result } from "../contract.ts";

const module = "FileSystem";
/** A `writeFile` larger than this goes to the host as a stream of {@link SLICE_BYTES} slices. */
const STREAMED_WRITE_BYTES = 4 * 1024 * 1024;
const SLICE_BYTES = 1024 * 1024;

const slices = (data: Uint8Array) => {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= data.length) return controller.close();
      controller.enqueue(data.subarray(at, at + SLICE_BYTES));
      at += SLICE_BYTES;
    },
  });
};

const collect = async (stream: ReadableStream<Uint8Array>) => {
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};
const TEMP = "/.tmp";

const unsupported = (method: string) =>
  Effect.fail(
    PlatformError.badArgument({
      module,
      method,
      description: `${method} is not supported by Executor's file system`,
    }),
  );

const toError = (method: string, path: string, error: ContractError) =>
  error.reason === "Unsupported" || error.reason === "TooLarge"
    ? PlatformError.badArgument({ module, method, description: error.message })
    : PlatformError.systemError({
        _tag:
          (["NotFound", "AlreadyExists", "BadResource", "PermissionDenied", "Busy"] as const).find(
            (tag) => tag === error.reason,
          ) ?? "Unknown",
        module,
        method,
        description: error.message,
        pathOrDescriptor: path,
      });

const info = (value: FileInfo): FileSystem.File.Info => ({
  type: value.type,
  mtime: value.mtime === null ? Option.none() : Option.some(new Date(value.mtime)),
  atime: Option.none(),
  birthtime: Option.none(),
  dev: 0n,
  ino: Option.none(),
  mode: value.type === "Directory" ? 0o755 : 0o644,
  nlink: Option.none(),
  uid: Option.none(),
  gid: Option.none(),
  rdev: Option.none(),
  size: ByteSize.bytes(value.size),
  blksize: Option.none(),
  blocks: Option.none(),
});

const resolve = (path: string) => {
  const parts: Array<string> = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
};

export const make = (files: HostFiles | undefined): FileSystem.FileSystem => {
  const call = <A>(method: string, path: string, f: (files: HostFiles) => Promise<Result<A>>) =>
    files === undefined
      ? Effect.fail(
          PlatformError.badArgument({ module, method, description: "Not running under Executor" }),
        )
      : Effect.flatMap(
          Effect.tryPromise({
            try: () => f(files),
            catch: (cause) =>
              PlatformError.systemError({
                _tag: "Unknown",
                module,
                method,
                description: String(cause),
                pathOrDescriptor: path,
              }),
          }),
          (result) =>
            result.ok
              ? Effect.succeed(result.value)
              : Effect.fail(toError(method, path, result.error)),
        );

  const stat = (path: string) =>
    Effect.map(
      call("stat", path, (f) => f.stat(resolve(path))),
      info,
    );
  const list = (path: string) => call("readDirectory", path, (f) => f.list(resolve(path)));
  const readDirectory = (
    path: string,
    options?: { readonly recursive?: boolean | undefined },
  ): Effect.Effect<Array<string>, PlatformError.PlatformError> =>
    Effect.flatMap(list(path), (names) =>
      options?.recursive !== true
        ? Effect.succeed([...names])
        : Effect.map(
            Effect.forEach(names, (name) =>
              Effect.flatMap(stat(`${path}/${name}`), (s) =>
                s.type === "Directory"
                  ? Effect.map(readDirectory(`${path}/${name}`, options), (inner) => [
                      name,
                      ...inner.map((n) => `${name}/${n}`),
                    ])
                  : Effect.succeed([name]),
              ),
            ),
            (nested) => nested.flat(),
          ),
    );
  const writeFile = (
    path: string,
    data: Uint8Array,
    options?: { readonly flag?: FileSystem.OpenFlag | undefined },
  ) =>
    call("writeFile", path, (f) =>
      f.write(resolve(path), data.length > STREAMED_WRITE_BYTES ? slices(data) : data, {
        append: options?.flag?.startsWith("a") === true,
        exclusive: options?.flag?.includes("x") === true,
      }),
    );

  const readFile = (path: string) =>
    call("readFile", path, async (f): Promise<Result<Uint8Array>> => {
      const opened = await f.stream(resolve(path));
      return opened.ok ? { ok: true, value: await collect(opened.value) } : opened;
    });

  const tempDirectory = (options?: {
    readonly directory?: string | undefined;
    readonly prefix?: string | undefined;
  }) => {
    const path = resolve(
      `${options?.directory ?? TEMP}/${options?.prefix ?? ""}${crypto.randomUUID()}`,
    );
    return Effect.as(
      call("makeTempDirectory", path, (f) => f.makeDirectory(path, { recursive: true })),
      path,
    );
  };
  const sink = (
    path: string,
    options?: { readonly flag?: FileSystem.OpenFlag | undefined },
  ): Sink.Sink<void, Uint8Array, never, PlatformError.PlatformError> =>
    Sink.unwrap(
      Effect.gen(function* () {
        const pipe = new TransformStream<Uint8Array, Uint8Array>();
        const writer = pipe.writable.getWriter();
        const ended = yield* Deferred.make<null, PlatformError.PlatformError>();
        yield* call("sink", path, (f) =>
          f.write(resolve(path), pipe.readable, {
            append: options?.flag?.startsWith("a") === true,
            exclusive: options?.flag?.includes("x") === true,
          }),
        ).pipe(Deferred.into(ended), Effect.forkScoped);
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => writer.abort("the write was abandoned").catch(() => undefined)),
        );
        const stopped = Effect.flatMap(Deferred.await(ended), () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module,
              method: "sink",
              description: "The host stopped reading before the end of the file",
              pathOrDescriptor: path,
            }),
          ),
        );
        const io = (method: string, f: () => Promise<void>) =>
          Effect.tryPromise({
            try: f,
            catch: (cause) =>
              PlatformError.systemError({
                _tag: "Unknown",
                module,
                method,
                description: String(cause),
                pathOrDescriptor: path,
              }),
          });
        return Sink.forEach((chunk: Uint8Array) =>
          Effect.raceFirst(
            io("sink", () => writer.write(chunk)),
            stopped,
          ),
        ).pipe(
          Sink.mapEffect(() =>
            Effect.andThen(
              io("sink", () => writer.close()),
              Effect.asVoid(Deferred.await(ended)),
            ),
          ),
        );
      }),
    );

  const fs = FileSystem.make({
    access: (path) => Effect.asVoid(stat(path)),
    copy: (from, to, options) =>
      call("copy", from, (f) =>
        f.copy(resolve(from), resolve(to), { overwrite: options?.overwrite === true }),
      ),
    copyFile: (from, to) =>
      call("copyFile", from, (f) => f.copy(resolve(from), resolve(to), { overwrite: true })),
    chmod: () => unsupported("chmod"),
    chown: () => unsupported("chown"),
    link: () => unsupported("link"),
    lstat: stat,
    makeDirectory: (path, options) =>
      call("makeDirectory", path, (f) =>
        f.makeDirectory(resolve(path), { recursive: options?.recursive === true }),
      ),
    makeTempDirectory: tempDirectory,
    makeTempDirectoryScoped: (options) =>
      Effect.acquireRelease(tempDirectory(options), (path) =>
        Effect.ignore(call("remove", path, (f) => f.remove(path, { recursive: true }))),
      ),
    makeTempFile: () => unsupported("makeTempFile"),
    makeTempFileScoped: () => unsupported("makeTempFileScoped"),
    open: () => unsupported("open"),
    readDirectory,
    readDirectoryEntries: (path) =>
      Effect.flatMap(list(path), (names) =>
        Effect.forEach(names, (name) =>
          Effect.map(stat(`${path}/${name}`), (s) => ({ name, type: s.type })),
        ),
      ),
    readFile: (path) => readFile(path),
    readLink: () => unsupported("readLink"),
    realPath: (path) => Effect.as(stat(path), resolve(path)),
    remove: (path, options) =>
      call("remove", path, (f) =>
        f.remove(resolve(path), { recursive: options?.recursive === true }),
      ).pipe(
        Effect.catchIf(
          (error) => options?.force === true && error.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
        Effect.asVoid,
      ),
    rename: (from, to) => call("rename", from, (f) => f.rename(resolve(from), resolve(to))),
    stat,
    symlink: () => unsupported("symlink"),
    truncate: () => unsupported("truncate"),
    utimes: () => unsupported("utimes"),
    watch: () =>
      Stream.fail(
        PlatformError.badArgument({
          module,
          method: "watch",
          description: "watch is not supported by Executor's file system",
        }),
      ),
    writeFile,
  });

  return {
    ...fs,
    readFile: (path) => readFile(path),
    stream: (path, options) =>
      Stream.unwrap(
        Effect.map(
          call("stream", path, (f) =>
            f.stream(resolve(path), {
              ...(options?.offset === undefined
                ? {}
                : {
                    offset: Number(
                      Option.match(ByteSize.fromInput(options.offset), {
                        onNone: () => 0n,
                        onSome: ByteSize.toBigInt,
                      }),
                    ),
                  }),
              ...(options?.bytesToRead === undefined
                ? {}
                : {
                    length: Number(
                      Option.match(ByteSize.fromInput(options.bytesToRead), {
                        onNone: () => 0n,
                        onSome: ByteSize.toBigInt,
                      }),
                    ),
                  }),
            }),
          ),
          (body) =>
            Stream.fromReadableStream({
              evaluate: () => body,
              onError: (cause) =>
                PlatformError.systemError({
                  _tag: "Unknown",
                  module,
                  method: "stream",
                  description: String(cause),
                  pathOrDescriptor: path,
                }),
            }),
        ),
      ),
    sink,
    writeFile,
  };
};

/**
 * `FileSystem`, and what Effect's HTTP modules need beside it to read uploads
 * (`Path`) and send files (`HttpPlatform`, with weak ETags from file info).
 */
export const layer = (files: HostFiles | undefined) => {
  const fs = Layer.succeed(FileSystem.FileSystem, make(files));
  return Layer.mergeAll(fs, Path.layer, Etag.layerWeak, HttpPlatform.layer.pipe(Layer.provide(fs)));
};
