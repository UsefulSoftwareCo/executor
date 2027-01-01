import { Effect, FileSystem, Option, Path, PlatformError, Ref, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ContractError, FileInfo } from "../../../apps-next/src/contract.ts";
import type { FileLimits } from "../contracts/limits.ts";
import { parseFilePath, validAppId } from "../stores/file-paths.ts";

type Reason = "NotFound" | "AlreadyExists" | "BadResource" | "TooLarge" | "Unsupported";

class Refused {
  readonly reason: Reason;
  readonly message: string;
  constructor(reason: Reason, message: string) {
    this.reason = reason;
    this.message = message;
  }
}

const refuse = (reason: Reason, message: string) => Effect.fail(new Refused(reason, message));

const fromPlatform = (error: PlatformError.PlatformError, path: string): Refused => {
  const tag = error.reason._tag;
  return tag === "NotFound"
    ? new Refused("NotFound", `${path} does not exist.`)
    : tag === "AlreadyExists"
      ? new Refused("AlreadyExists", `${path} already exists.`)
      : new Refused("BadResource", `${path} could not be used: ${tag}.`);
};

const ok = (value: unknown) => HttpServerResponse.jsonUnsafe({ ok: true, value });
const failed = (refused: Refused, status = 200) =>
  HttpServerResponse.jsonUnsafe(
    {
      ok: false,
      error: { reason: refused.reason, message: refused.message } satisfies ContractError,
    },
    { status, headers: { "x-apps-host-error": "1" } },
  );

export const makeFileStore = (options: {
  readonly directory: string;
  readonly limits: FileLimits;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(options.directory, "files");
    const partial = path.join(options.directory, "files-partial");
    yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
    yield* fs.makeDirectory(partial, { recursive: true, mode: 0o700 });
    const usage = yield* Ref.make(new Map<string, number>());

    const appRoot = (app: string) =>
      validAppId(app)
        ? Effect.succeed(path.join(root, app))
        : refuse("BadResource", "The app id is not valid.");

    const within = (app: string, requested: string | null) =>
      Effect.gen(function* () {
        const base = yield* appRoot(app);
        const parsed = parseFilePath(requested);
        if (!parsed.ok) return yield* refuse("BadResource", parsed.message);
        const parts = parsed.parts;
        yield* fs.makeDirectory(base, { recursive: true, mode: 0o700 }).pipe(Effect.orDie);
        const target = path.join(base, ...parts);
        const real = yield* fs.realPath(base).pipe(Effect.orDie);
        let probe = target;
        while (!(yield* fs.exists(probe).pipe(Effect.orDie))) probe = path.dirname(probe);
        const resolved = yield* fs.realPath(probe).pipe(Effect.orDie);
        if (resolved !== real && !resolved.startsWith(`${real}${path.sep}`))
          return yield* refuse("BadResource", `${requested} leaves the app's files.`);
        return { base, target, display: `/${parts.join("/")}` };
      });

    const sizeOf = (directory: string): Effect.Effect<number> =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(directory).pipe(Effect.orDie))) return 0;
        let total = 0;
        for (const name of yield* fs.readDirectory(directory).pipe(Effect.orDie)) {
          const entry = path.join(directory, name);
          const info = yield* fs.stat(entry).pipe(Effect.orDie);
          total += info.type === "Directory" ? yield* sizeOf(entry) : Number(info.size);
        }
        return total;
      });

    const used = (app: string, base: string) =>
      Effect.gen(function* () {
        const known = (yield* Ref.get(usage)).get(app);
        if (known !== undefined) return known;
        const measured = yield* sizeOf(base);
        yield* Ref.update(usage, (map) => new Map(map).set(app, measured));
        return measured;
      });
    const forget = (app: string) =>
      Ref.update(usage, (map) => {
        const next = new Map(map);
        next.delete(app);
        return next;
      });

    const info = (target: string) =>
      Effect.map(fs.stat(target), (stat): FileInfo => ({
        type: stat.type === "Directory" ? "Directory" : "File",
        size: Number(stat.size),
        mtime: Option.match(stat.mtime, { onNone: () => null, onSome: (date) => date.getTime() }),
      }));

    const write = (app: string, url: URL, request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const { base, target, display } = yield* within(app, url.searchParams.get("path"));
        const append = url.searchParams.get("append") === "true";
        const exclusive = url.searchParams.get("exclusive") === "true";
        const exists = yield* fs.exists(target).pipe(Effect.orDie);
        if (exclusive && exists)
          return yield* refuse("AlreadyExists", `${display} already exists.`);
        if (!(yield* fs.exists(path.dirname(target)).pipe(Effect.orDie)))
          return yield* refuse("NotFound", `The directory of ${display} does not exist.`);
        const before = exists ? Number((yield* fs.stat(target).pipe(Effect.orDie)).size) : 0;
        const room = options.limits.appBytes - ((yield* used(app, base)) - (append ? 0 : before));
        const allowed = Math.min(options.limits.writeBytes, room);
        const temporary = path.join(partial, `${app}-${crypto.randomUUID()}`);
        if (append && exists) yield* fs.copyFile(target, temporary).pipe(Effect.orDie);
        const written = yield* Ref.make(0);
        const tooLarge = new Refused(
          "TooLarge",
          allowed < options.limits.writeBytes
            ? `The app's files may hold at most ${options.limits.appBytes} bytes.`
            : `One write may be at most ${options.limits.writeBytes} bytes.`,
        );
        const result = yield* request.stream.pipe(
          Stream.mapEffect((chunk) =>
            Effect.flatMap(
              Ref.updateAndGet(written, (count) => count + chunk.length),
              (count) => (count > allowed ? Effect.fail(tooLarge) : Effect.succeed(chunk)),
            ),
          ),
          Stream.run(fs.sink(temporary, { flag: append && exists ? "a" : "w" })),
          Effect.result,
        );
        if (result._tag === "Failure") {
          yield* fs.remove(temporary).pipe(Effect.ignore);
          return yield* result.failure instanceof Refused
            ? Effect.fail(result.failure)
            : refuse("BadResource", `${display} could not be written.`);
        }
        yield* fs.rename(temporary, target).pipe(Effect.orDie);
        const size = Number((yield* fs.stat(target).pipe(Effect.orDie)).size);
        yield* Ref.update(usage, (map) =>
          new Map(map).set(app, (map.get(app) ?? 0) - before + size),
        );
        return ok(null);
      });

    const read = (app: string, url: URL) =>
      Effect.gen(function* () {
        const { target, display } = yield* within(app, url.searchParams.get("path"));
        const stat = yield* info(target).pipe(
          Effect.mapError((error) => fromPlatform(error, display)),
        );
        if (stat.type !== "File") return yield* refuse("BadResource", `${display} is a directory.`);
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const length = url.searchParams.get("length");
        return HttpServerResponse.stream(
          fs.stream(target, {
            offset,
            ...(length === null ? {} : { bytesToRead: Number(length) }),
          }),
          { contentType: "application/octet-stream" },
        );
      });

    const json = <A>(
      effect: Effect.Effect<A, Refused | PlatformError.PlatformError>,
      display: string,
    ) =>
      effect.pipe(
        Effect.map(ok),
        Effect.mapError((error) =>
          error instanceof Refused ? error : fromPlatform(error, display),
        ),
      );

    const removeApp = (app: string) =>
      Effect.gen(function* () {
        const base = yield* appRoot(app).pipe(Effect.orDie);
        yield* fs
          .remove(base, { recursive: true })
          .pipe(
            Effect.catchTag("PlatformError", (error) =>
              error.reason._tag === "NotFound" ? Effect.void : Effect.fail(error),
            ),
          );
        yield* forget(app);
        return true;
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
          case "stat": {
            const { target, display } = yield* within(app, url.searchParams.get("path"));
            return yield* json(info(target), display);
          }
          case "list": {
            const { target, display } = yield* within(app, url.searchParams.get("path"));
            return yield* json(fs.readDirectory(target), display);
          }
          case "mkdir": {
            const { target, display } = yield* within(app, url.searchParams.get("path"));
            return yield* json(
              fs
                .makeDirectory(target, { recursive: url.searchParams.get("recursive") === "true" })
                .pipe(Effect.as(null)),
              display,
            );
          }
          case "copy":
          case "rename": {
            const from = yield* within(app, url.searchParams.get("from"));
            const to = yield* within(app, url.searchParams.get("to"));
            if (from.target === to.target) {
              if (!(yield* fs.exists(from.target).pipe(Effect.orDie)))
                return yield* refuse("NotFound", `${from.display} does not exist.`);
              return yield* json(Effect.succeed(null), from.display);
            }
            if (operation === "rename")
              return yield* json(
                fs.rename(from.target, to.target).pipe(Effect.as(null)),
                from.display,
              );
            const targetExists = yield* fs.exists(to.target).pipe(Effect.orDie);
            if (url.searchParams.get("overwrite") !== "true" && targetExists)
              return yield* refuse("AlreadyExists", `${to.display} already exists.`);
            if (yield* fs.exists(from.target).pipe(Effect.orDie)) {
              const bytesAt = (target: string) =>
                Effect.flatMap(fs.stat(target).pipe(Effect.orDie), (stat) =>
                  stat.type === "Directory" ? sizeOf(target) : Effect.succeed(Number(stat.size)),
                );
              const growth =
                (yield* bytesAt(from.target)) - (targetExists ? yield* bytesAt(to.target) : 0);
              const room = options.limits.appBytes - (yield* used(app, from.base));
              if (growth > room)
                return yield* refuse(
                  "TooLarge",
                  `Copying ${from.display} would take the app's files past ${options.limits.appBytes} bytes.`,
                );
            }
            const result = yield* json(
              fs.copy(from.target, to.target, { overwrite: true }).pipe(Effect.as(null)),
              from.display,
            );
            yield* forget(app);
            return result;
          }
          case "remove": {
            const { target, display } = yield* within(app, url.searchParams.get("path"));
            const result = yield* json(
              fs
                .remove(target, { recursive: url.searchParams.get("recursive") === "true" })
                .pipe(Effect.as(null)),
              display,
            );
            yield* forget(app);
            return result;
          }
          case "usage":
            return ok(yield* sizeOf(yield* appRoot(app)));
          case "purge":
            return ok({ left: !(yield* removeApp(app)) });
          default:
            return yield* refuse("Unsupported", `${operation} is not a file operation.`);
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed(
            error instanceof Refused
              ? failed(error, operation === "read" ? 400 : 200)
              : failed(new Refused("BadResource", String(error))),
          ),
        ),
      );

    return { handle, removeApp };
  });
