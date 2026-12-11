import { Deferred, Effect, FileSystem, Path, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { forwarder } from "./forwarder.ts";

export class PostgresFailed extends Schema.TaggedError<PostgresFailed>()("PostgresFailed", {
  step: Schema.Literals(["binaries", "initdb", "create-database", "start", "log"]),
  detail: Schema.String,
}) {
  override get message() {
    return `Postgres ${this.step} failed: ${this.detail}`;
  }
}

const Binaries = Schema.Struct({ initdb: Schema.String, postgres: Schema.String });

export const postgresUser = "executor";
export const postgresDatabase = "executor";
const passwordFile = "lab-password";
const ready = "database system is ready to accept connections";

const binaries = Effect.tryPromise({
  try: () => import(`@embedded-postgres/${process.platform}-${process.arch}`),
  catch: () =>
    new PostgresFailed({
      step: "binaries",
      detail: `no @embedded-postgres package for ${process.platform}-${process.arch}`,
    }),
}).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(Binaries)),
  Effect.mapError((error) => new PostgresFailed({ step: "binaries", detail: error.message })),
);

const run = (
  step: PostgresFailed["step"],
  command: string,
  args: ReadonlyArray<string>,
  input?: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          env: { LC_ALL: "C", TZ: "UTC" },
          extendEnv: false,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      yield* Stream.make(new TextEncoder().encode(input ?? "")).pipe(Stream.run(child.stdin));
      const [output, code] = yield* Effect.all(
        [child.all.pipe(Stream.decodeText, Stream.mkString), child.exitCode],
        { concurrency: 2 },
      );
      if (code !== 0)
        return yield* new PostgresFailed({ step, detail: `exit ${code}: ${output.slice(-2000)}` });
    }),
  ).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new PostgresFailed({ step, detail: error.message })),
    ),
  );

export const createCluster = (directory: string, password: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const bin = yield* binaries;
    yield* fs.makeDirectory(path.dirname(directory), { recursive: true });
    const secret = path.join(path.dirname(directory), `${path.basename(directory)}.password`);
    yield* fs.writeFileString(secret, Redacted.value(password), { mode: 0o600 });
    yield* run("initdb", bin.initdb, [
      "-D",
      directory,
      "-U",
      postgresUser,
      `--pwfile=${secret}`,
      "--auth-local=trust",
      "--auth-host=scram-sha-256",
      "--encoding=UTF8",
      "--locale=C",
      "--no-instructions",
    ]);
    yield* fs.remove(secret);
    yield* fs.writeFileString(path.join(directory, passwordFile), Redacted.value(password), {
      mode: 0o600,
    });
    yield* run(
      "create-database",
      bin.postgres,
      ["--single", "-D", directory, "postgres"],
      `CREATE DATABASE ${postgresDatabase};\n`,
    );
  });

export const postgresLogBeside = (productLogFile: string) =>
  `${productLogFile.replace(/\.log$/u, "")}-postgres.log`;

export interface Postgres {
  readonly port: number;
  readonly url: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
  readonly pid: number;
  readonly logged: (
    what: string,
    matches: (line: string) => boolean,
  ) => Effect.Effect<Deferred.Deferred<string, PostgresFailed>>;
}

interface LineWait {
  readonly what: string;
  readonly matches: (line: string) => boolean;
  readonly found: Deferred.Deferred<string, PostgresFailed>;
}

export const startPostgres = (directory: string, logFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const bin = yield* binaries;
    const password = Redacted.make(yield* fs.readFileString(path.join(directory, passwordFile)));
    const sockets = yield* fs.makeTempDirectoryScoped({ prefix: "lab-pg-" });
    const log = yield* fs.open(logFile, { flag: "a", mode: 0o600 });
    const child = yield* spawner
      .spawn(
        ChildProcess.make(
          bin.postgres,
          [
            "-D",
            directory,
            "-c",
            "listen_addresses=",
            "-c",
            `unix_socket_directories=${sockets}`,
            "-c",
            "fsync=off",
            "-c",
            "synchronous_commit=off",
            "-c",
            "full_page_writes=off",
            "-c",
            "max_connections=200",
            "-c",
            "log_connections=on",
          ],
          {
            env: { LC_ALL: "C", TZ: "UTC" },
            extendEnv: false,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            killSignal: "SIGINT",
            forceKillAfter: "10 seconds",
          },
        ),
      )
      .pipe(
        Effect.mapError((error) => new PostgresFailed({ step: "start", detail: error.message })),
      );
    const started = yield* Deferred.make<void>();
    const waits = new Set<LineWait>();
    let ended = false;
    let writeFailed = false;
    const endedBefore = (what: string) =>
      new PostgresFailed({
        step: "log",
        detail: `its output ended before it logged ${what}; see ${logFile}`,
      });
    const written = (bytes: Uint8Array) =>
      log.writeAll(bytes).pipe(
        Effect.catch((error) =>
          writeFailed
            ? Effect.void
            : Effect.sync(() => {
                writeFailed = true;
              }).pipe(
                Effect.andThen(
                  Effect.logWarning(
                    `Postgres keeps running, but its log could not be written to ${logFile}: ${error.message}`,
                  ),
                ),
              ),
        ),
      );
    const seen = (line: string) =>
      Effect.gen(function* () {
        if (line.includes(ready)) yield* Deferred.succeed(started, undefined);
        for (const wait of waits)
          if (wait.matches(line)) {
            waits.delete(wait);
            yield* Deferred.succeed(wait.found, line);
          }
      });
    const end = Effect.gen(function* () {
      ended = true;
      for (const wait of waits) {
        waits.delete(wait);
        yield* Deferred.fail(wait.found, endedBefore(wait.what));
      }
    });
    yield* child.all.pipe(
      Stream.tap(written),
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(seen),
      Effect.ignore,
      Effect.ensuring(end),
      Effect.forkScoped,
    );
    const logged = (what: string, matches: (line: string) => boolean) =>
      Effect.gen(function* () {
        const found = yield* Deferred.make<string, PostgresFailed>();
        if (ended) yield* Deferred.fail(found, endedBefore(what));
        else waits.add({ what, matches, found });
        return found;
      });
    yield* Deferred.await(started).pipe(
      Effect.raceFirst(
        child.exitCode.pipe(
          Effect.ignore,
          Effect.andThen(
            Effect.fail(new PostgresFailed({ step: "start", detail: `exited; see ${logFile}` })),
          ),
        ),
      ),
    );
    const front = yield* forwarder({
      listen: "loopback-v4",
      target: { path: path.join(sockets, ".s.PGSQL.5432") },
    }).pipe(
      Effect.mapError((error) => new PostgresFailed({ step: "start", detail: error.message })),
    );
    return {
      port: front.port,
      password,
      pid: child.pid,
      logged,
      url: Redacted.make(
        `postgresql://${postgresUser}:${encodeURIComponent(Redacted.value(password))}@127.0.0.1:${front.port}/${postgresDatabase}?sslmode=disable`,
      ),
    } satisfies Postgres;
  });
