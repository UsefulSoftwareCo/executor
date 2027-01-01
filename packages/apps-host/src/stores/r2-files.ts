import { pageProgress } from "@executor-js/utils/paging";
import { Clock, Effect, Fiber, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ContractError, FileInfo } from "../../../apps-next/src/contract.ts";
import type { FileLimits } from "../contracts/limits.ts";
import type { FileStore } from "../node/host-client.ts";
import { parseFilePath, validAppId } from "./file-paths.ts";

export interface R2FileObjectLike {
  readonly key: string;
  readonly size: number;
  readonly uploaded: Date;
}

export interface R2FileBodyLike extends R2FileObjectLike {
  readonly body: ReadableStream<Uint8Array>;
}

export interface R2UploadedPartLike {
  readonly partNumber: number;
  readonly etag: string;
}

export interface R2MultipartUploadLike {
  readonly uploadPart: (partNumber: number, value: Uint8Array) => Promise<R2UploadedPartLike>;
  readonly complete: (parts: ReadonlyArray<R2UploadedPartLike>) => Promise<unknown>;
  readonly abort: () => Promise<void>;
}

export interface R2FilesBucketLike {
  readonly get: (
    key: string,
    options?: { readonly range?: { readonly offset?: number; readonly length?: number } },
  ) => Promise<R2FileBodyLike | null>;
  readonly head: (key: string) => Promise<R2FileObjectLike | null>;
  readonly put: (key: string, value: Uint8Array) => Promise<unknown>;
  readonly delete: (keys: string | ReadonlyArray<string>) => Promise<void>;
  readonly list: (options: {
    readonly prefix: string;
    readonly delimiter?: string;
    readonly cursor?: string;
  }) => Promise<{
    readonly objects: ReadonlyArray<R2FileObjectLike>;
    readonly delimitedPrefixes: ReadonlyArray<string>;
    readonly truncated: boolean;
    readonly cursor?: string;
  }>;
  readonly createMultipartUpload: (key: string) => Promise<R2MultipartUploadLike>;
}

export const FilesPrefix = (app: string) => `${app}/`;

export const FILE_PART_BYTES = 8 * 1024 * 1024;
const DELETE_BATCH = 1_000;
const PURGE_PAGES = 4;
const PURGE_ROUNDS = 12;
const PURGE_MS = 60_000;
const MAX_KEY_BYTES = 1_024;
export const SIZE_CHANGE_HEADER = "x-apps-files-size-change";

type Reason = "NotFound" | "AlreadyExists" | "BadResource" | "TooLarge" | "Unsupported";

class Refused {
  readonly reason: Reason;
  readonly message: string;
  constructor(reason: Reason, message: string) {
    this.reason = reason;
    this.message = message;
  }
}

class Stopped {
  readonly refused: Refused;
  readonly added: number;
  constructor(refused: Refused, added: number) {
    this.refused = refused;
    this.added = added;
  }
}

const refuse = (reason: Reason, message: string) => Effect.fail(new Refused(reason, message));

const answered = (value: unknown, sizeChange = 0) =>
  HttpServerResponse.jsonUnsafe(
    { ok: true, value },
    sizeChange === 0 ? {} : { headers: { [SIZE_CHANGE_HEADER]: String(sizeChange) } },
  );

const failed = (refused: Refused, status: number, sizeChange: number) =>
  HttpServerResponse.jsonUnsafe(
    {
      ok: false,
      error: { reason: refused.reason, message: refused.message } satisfies ContractError,
    },
    {
      status,
      headers: {
        "x-apps-host-error": "1",
        ...(sizeChange === 0 ? {} : { [SIZE_CHANGE_HEADER]: String(sizeChange) }),
      },
    },
  );

interface Located {
  readonly parts: ReadonlyArray<string>;
  readonly display: string;
  readonly file: string;
  readonly directory: string;
}

const concat = (chunks: ReadonlyArray<Uint8Array>, size: number) => {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

export const r2FileStore = (bucket: R2FilesBucketLike, limits: FileLimits): FileStore => {
  const call = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new Refused("BadResource", `The file store could not be used: ${String(cause)}.`),
    });

  const listAll = (prefix: string, delimiter?: string) =>
    Effect.gen(function* () {
      const objects: Array<R2FileObjectLike> = [];
      const prefixes: Array<string> = [];
      const progress = pageProgress("stored files");
      let cursor: string | undefined;
      do {
        const page = yield* call(() =>
          bucket.list({
            prefix,
            ...(delimiter === undefined ? {} : { delimiter }),
            ...(cursor === undefined ? {} : { cursor }),
          }),
        );
        objects.push(...page.objects);
        prefixes.push(...page.delimitedPrefixes);
        cursor = page.truncated ? page.cursor : undefined;
        yield* progress(cursor).pipe(
          Effect.mapError((stalled) => new Refused("BadResource", stalled.message)),
        );
      } while (cursor !== undefined);
      return { objects, prefixes };
    });

  const locate = (app: string, requested: string | null) =>
    Effect.gen(function* () {
      if (!validAppId(app)) return yield* refuse("BadResource", "The app id is not valid.");
      const parsed = parseFilePath(requested);
      if (!parsed.ok) return yield* refuse("BadResource", parsed.message);
      const base = FilesPrefix(app);
      const file = `${base}${parsed.parts.join("/")}`;
      const directory = parsed.parts.length === 0 ? base : `${file}/`;
      if (new TextEncoder().encode(directory).length > MAX_KEY_BYTES)
        return yield* refuse(
          "BadResource",
          `${parsed.display} is too long: a path may be at most about ${MAX_KEY_BYTES - base.length - 1} bytes on Executor Cloud.`,
        );
      return { parts: parsed.parts, display: parsed.display, file, directory } satisfies Located;
    });

  const parentOf = (app: string, at: Located) => locate(app, `/${at.parts.slice(0, -1).join("/")}`);

  const fileAt = (at: Located) =>
    at.parts.length === 0 ? Effect.succeed(null) : call(() => bucket.head(at.file));

  const directoryExists = (at: Located) =>
    Effect.gen(function* () {
      if (at.parts.length === 0) return true;
      if ((yield* call(() => bucket.head(at.directory))) !== null) return true;
      const page = yield* call(() => bucket.list({ prefix: at.directory }));
      return page.objects.length > 0 || page.delimitedPrefixes.length > 0;
    });

  const usage = (app: string) =>
    Effect.map(listAll(FilesPrefix(app)), ({ objects }) =>
      objects.reduce((total, object) => total + (object.key.endsWith("/") ? 0 : object.size), 0),
    );

  const roomOf = (app: string, url: URL) =>
    Effect.gen(function* () {
      const given = url.searchParams.get("room");
      if (given !== null && /^\d+$/u.test(given)) return Number(given);
      return limits.appBytes - (yield* usage(app));
    });

  const upload = (
    key: string,
    source: Stream.Stream<Uint8Array, Refused>,
    allowed: number,
    tooLarge: Refused,
  ) =>
    Effect.gen(function* () {
      let pending: Array<Uint8Array> = [];
      let pendingBytes = 0;
      let total = 0;
      let multipart: R2MultipartUploadLike | undefined;
      const parts: Array<R2UploadedPartLike> = [];
      const flush = (bytes: Uint8Array) =>
        Effect.gen(function* () {
          multipart ??= yield* call(() => bucket.createMultipartUpload(key));
          const open = multipart;
          parts.push(yield* call(() => open.uploadPart(parts.length + 1, bytes)));
        });
      const written = yield* Stream.runForEach(source, (chunk) =>
        Effect.gen(function* () {
          total += chunk.length;
          if (total > allowed) return yield* Effect.fail(tooLarge);
          let rest = chunk;
          while (pendingBytes + rest.length >= FILE_PART_BYTES) {
            const take = FILE_PART_BYTES - pendingBytes;
            pending.push(rest.subarray(0, take));
            yield* flush(concat(pending, FILE_PART_BYTES));
            pending = [];
            pendingBytes = 0;
            rest = rest.subarray(take);
          }
          if (rest.length > 0) {
            pending.push(rest.slice());
            pendingBytes += rest.length;
          }
        }),
      ).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const last = concat(pending, pendingBytes);
            if (multipart === undefined) {
              yield* call(() => bucket.put(key, last));
              return total;
            }
            const open = multipart;
            if (last.length > 0) yield* flush(last);
            yield* call(() => open.complete(parts));
            return total;
          }),
        ),
        Effect.tapError(() =>
          multipart === undefined ? Effect.void : Effect.ignore(call(() => multipart!.abort())),
        ),
      );
      return written;
    });

  const bodyOf = (key: string) =>
    Effect.flatMap(
      call(() => bucket.get(key)),
      (object) =>
        object === null
          ? refuse("NotFound", "A file moved while it was being copied.")
          : Effect.succeed(
              Stream.fromReadableStream({
                evaluate: () => object.body,
                onError: (cause) => new Refused("BadResource", String(cause)),
              }),
            ),
    );

  const write = (app: string, url: URL, request: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      if (at.parts.length === 0) return yield* refuse("BadResource", "/ is a directory.");
      const append = url.searchParams.get("append") === "true";
      const exclusive = url.searchParams.get("exclusive") === "true";
      const existing = yield* fileAt(at);
      if (exclusive && existing !== null)
        return yield* refuse("AlreadyExists", `${at.display} already exists.`);
      if (yield* directoryExists(at))
        return yield* refuse("BadResource", `${at.display} is a directory.`);
      if (!(yield* directoryExists(yield* parentOf(app, at))))
        return yield* refuse("NotFound", `The directory of ${at.display} does not exist.`);
      const before = existing?.size ?? 0;
      const room = (yield* roomOf(app, url)) + (append ? 0 : before);
      const allowed = Math.min(limits.writeBytes, room);
      const tooLarge = new Refused(
        "TooLarge",
        allowed < limits.writeBytes
          ? `The app's files may hold at most ${limits.appBytes} bytes.`
          : `One write may be at most ${limits.writeBytes} bytes.`,
      );
      const incoming = request.stream.pipe(
        Stream.mapError((cause) => new Refused("BadResource", String(cause))),
      );
      const source =
        append && existing !== null ? Stream.concat(yield* bodyOf(at.file), incoming) : incoming;
      const total = yield* upload(
        at.file,
        source,
        append && existing !== null ? allowed + before : allowed,
        tooLarge,
      );
      return answered(null, total - before);
    });

  const read = (app: string, url: URL) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const length = url.searchParams.get("length");
      const object =
        at.parts.length === 0
          ? null
          : yield* call(() =>
              bucket.get(at.file, {
                range: { offset, ...(length === null ? {} : { length: Number(length) }) },
              }),
            );
      if (object === null)
        return yield* (yield* directoryExists(at))
          ? refuse("BadResource", `${at.display} is a directory.`)
          : refuse("NotFound", `${at.display} does not exist.`);
      return HttpServerResponse.raw(object.body, {
        headers: { "content-type": "application/octet-stream" },
      });
    });

  const stat = (app: string, url: URL) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      const file = yield* fileAt(at);
      if (file !== null)
        return answered({
          type: "File",
          size: file.size,
          mtime: file.uploaded.getTime(),
        } satisfies FileInfo);
      if (!(yield* directoryExists(at)))
        return yield* refuse("NotFound", `${at.display} does not exist.`);
      const marker = at.parts.length === 0 ? null : yield* call(() => bucket.head(at.directory));
      return answered({
        type: "Directory",
        size: 0,
        mtime: marker === null ? null : marker.uploaded.getTime(),
      } satisfies FileInfo);
    });

  const list = (app: string, url: URL) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      if ((yield* fileAt(at)) !== null)
        return yield* refuse("BadResource", `${at.display} is a file, not a directory.`);
      if (!(yield* directoryExists(at)))
        return yield* refuse("NotFound", `${at.display} does not exist.`);
      const { objects, prefixes } = yield* listAll(at.directory, "/");
      const names = new Set<string>();
      for (const object of objects) {
        const name = object.key.slice(at.directory.length);
        if (name !== "") names.add(name);
      }
      for (const prefix of prefixes) names.add(prefix.slice(at.directory.length, -1));
      return answered([...names].sort());
    });

  const makeDirectory = (app: string, url: URL) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      const recursive = url.searchParams.get("recursive") === "true";
      if ((yield* fileAt(at)) !== null)
        return yield* refuse("AlreadyExists", `${at.display} already exists.`);
      if (yield* directoryExists(at))
        return recursive
          ? answered(null)
          : yield* refuse("AlreadyExists", `${at.display} already exists.`);
      for (let depth = 1; depth < at.parts.length; depth++) {
        const ancestor = yield* locate(app, `/${at.parts.slice(0, depth).join("/")}`);
        if ((yield* fileAt(ancestor)) !== null)
          return yield* refuse("BadResource", `${ancestor.display} is a file, not a directory.`);
        if (!(yield* directoryExists(ancestor))) {
          if (!recursive)
            return yield* refuse("NotFound", `The directory of ${at.display} does not exist.`);
          yield* call(() => bucket.put(ancestor.directory, new Uint8Array()));
        }
      }
      yield* call(() => bucket.put(at.directory, new Uint8Array()));
      return answered(null);
    });

  const objectsUnder = (at: Located) => Effect.map(listAll(at.directory), ({ objects }) => objects);

  const transfer = (app: string, operation: "copy" | "rename", url: URL) =>
    Effect.gen(function* () {
      const from = yield* locate(app, url.searchParams.get("from"));
      const to = yield* locate(app, url.searchParams.get("to"));
      const overwrite = operation === "rename" || url.searchParams.get("overwrite") === "true";
      if (from.parts.length === 0)
        return yield* refuse("BadResource", "/ cannot be moved or copied.");
      if (from.file === to.file) {
        if ((yield* fileAt(from)) === null && !(yield* directoryExists(from)))
          return yield* refuse("NotFound", `${from.display} does not exist.`);
        return answered(null, 0);
      }
      if (
        to.parts.length > from.parts.length &&
        from.parts.every((part, i) => to.parts[i] === part)
      )
        return yield* refuse("BadResource", `${to.display} is inside ${from.display}.`);
      const file = yield* fileAt(from);
      const isDirectory = file === null && (yield* directoryExists(from));
      if (file === null && !isDirectory)
        return yield* refuse("NotFound", `${from.display} does not exist.`);
      if (!(yield* directoryExists(yield* parentOf(app, to))))
        return yield* refuse("NotFound", `The directory of ${to.display} does not exist.`);
      const targetFile = yield* fileAt(to);
      const targetExists = targetFile !== null || (yield* directoryExists(to));
      if (targetExists && !overwrite)
        return yield* refuse("AlreadyExists", `${to.display} already exists.`);
      if (targetExists && isDirectory !== (targetFile === null))
        return yield* refuse(
          "BadResource",
          `${to.display} is a ${targetFile === null ? "directory" : "file"} and ${from.display} is not.`,
        );
      const moves: Array<{ readonly from: string; readonly to: string; readonly size: number }> =
        file !== null
          ? [{ from: from.file, to: to.file, size: file.size }]
          : (yield* objectsUnder(from)).map((object) => ({
              from: object.key,
              to: `${to.directory}${object.key.slice(from.directory.length)}`,
              size: object.key.endsWith("/") ? 0 : object.size,
            }));
      if (isDirectory && !moves.some((move) => move.from === from.directory))
        moves.unshift({ from: from.directory, to: to.directory, size: 0 });
      if (operation === "copy") {
        const growth =
          moves.reduce((total, move) => total + move.size, 0) - (targetFile?.size ?? 0);
        if (growth > (yield* roomOf(app, url)))
          return yield* refuse(
            "TooLarge",
            `Copying ${from.display} would take the app's files past ${limits.appBytes} bytes.`,
          );
      }
      let done = 0;
      let added = 0;
      for (const move of moves) {
        const step = Effect.gen(function* () {
          if (move.from.endsWith("/")) yield* call(() => bucket.put(move.to, new Uint8Array()));
          else {
            const target = yield* call(() => bucket.head(move.to));
            yield* upload(
              move.to,
              yield* bodyOf(move.from),
              Number.POSITIVE_INFINITY,
              new Refused("TooLarge", ""),
            );
            added += move.size - (target?.size ?? 0);
          }
          if (operation === "rename") {
            yield* call(() => bucket.delete(move.from));
            added -= move.size;
          }
        });
        const result = yield* Effect.result(step);
        if (result._tag === "Failure")
          return yield* Effect.fail(
            new Stopped(
              new Refused(
                "BadResource",
                `${operation === "rename" ? "Renaming" : "Copying"} ${from.display} to ${to.display} stopped after ${done} of ${moves.length} objects, because Executor Cloud ${operation === "rename" ? "renames" : "copies"} a directory one file at a time: ${result.failure.message} ${operation === "rename" ? `The files already moved are under ${to.display}; the rest are still under ${from.display}.` : `The files already copied are under ${to.display}.`}`,
              ),
              added,
            ),
          );
        done += 1;
      }
      return answered(null, added);
    });

  const remove = (app: string, url: URL) =>
    Effect.gen(function* () {
      const at = yield* locate(app, url.searchParams.get("path"));
      const recursive = url.searchParams.get("recursive") === "true";
      const file = yield* fileAt(at);
      if (file !== null) {
        yield* call(() => bucket.delete(at.file));
        return answered(null, -file.size);
      }
      if (!(yield* directoryExists(at)))
        return yield* refuse("NotFound", `${at.display} does not exist.`);
      const objects = yield* objectsUnder(at);
      const contents = objects.filter((object) => object.key !== at.directory);
      if (contents.length > 0 && !recursive)
        return yield* refuse("BadResource", `${at.display} is not empty.`);
      let removed = 0;
      for (let start = 0; start < objects.length; start += DELETE_BATCH) {
        const batch = objects.slice(start, start + DELETE_BATCH);
        const result = yield* Effect.result(
          call(() => bucket.delete(batch.map((object) => object.key))),
        );
        if (result._tag === "Failure")
          return yield* Effect.fail(
            new Stopped(
              new Refused(
                "BadResource",
                `Removing ${at.display} stopped after ${start} of ${objects.length} objects, because Executor Cloud removes a directory ${DELETE_BATCH} objects at a time: ${result.failure.message} The rest are still under ${at.display}.`,
              ),
              -removed,
            ),
          );
        removed += batch.reduce(
          (total, object) => total + (object.key.endsWith("/") ? 0 : object.size),
          0,
        );
      }
      return answered(null, -removed);
    });

  const removeApp = (app: string, batch = false) =>
    Effect.gen(function* () {
      if (!validAppId(app)) return true;
      const ends = (yield* Clock.currentTimeMillis) + PURGE_MS;
      let cursor: string | undefined;
      let found = 0;
      for (let round = 0; !batch || round < PURGE_ROUNDS; round++) {
        if (batch && (yield* Clock.currentTimeMillis) >= ends) return false;
        let ended = false;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const deletes: Array<Fiber.Fiber<void, Refused>> = [];
            for (let page = 0; page < PURGE_PAGES && !ended; page++) {
              const listed = yield* call(() =>
                bucket.list({
                  prefix: FilesPrefix(app),
                  ...(cursor === undefined ? {} : { cursor }),
                }),
              );
              if (listed.truncated && listed.cursor === undefined)
                return yield* refuse("BadResource", "The file store ended its list half way.");
              const keys = listed.objects.map((object) => object.key);
              found += keys.length;
              if (keys.length > 0)
                deletes.push(yield* Effect.forkScoped(call(() => bucket.delete(keys))));
              cursor = listed.truncated ? listed.cursor : undefined;
              ended = cursor === undefined;
            }
            yield* Effect.forEach(deletes, Fiber.join, { discard: true });
          }),
        );
        if (ended && found === 0) return true;
        if (ended) found = 0;
      }
      return false;
    });

  const handle = (
    app: string,
    operation: string,
    url: URL,
    request: HttpServerRequest.HttpServerRequest,
  ) =>
    Effect.gen(function* () {
      switch (operation) {
        case "read":
          return yield* read(app, url);
        case "write":
          return yield* write(app, url, request);
        case "stat":
          return yield* stat(app, url);
        case "list":
          return yield* list(app, url);
        case "mkdir":
          return yield* makeDirectory(app, url);
        case "copy":
        case "rename":
          return yield* transfer(app, operation, url);
        case "remove":
          return yield* remove(app, url);
        case "purge":
          return answered({
            left: !(yield* removeApp(app, url.searchParams.has("batch"))),
          });
        case "usage":
          if (!validAppId(app)) return yield* refuse("BadResource", "The app id is not valid.");
          return answered(yield* usage(app));
        default:
          return yield* refuse("Unsupported", `${operation} is not a file operation.`);
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error instanceof Refused
            ? failed(error, operation === "read" ? 400 : 200, 0)
            : error instanceof Stopped
              ? failed(error.refused, 200, error.added)
              : failed(new Refused("BadResource", String(error)), 200, 0),
        ),
      ),
    );

  return { handle, removeApp };
};
