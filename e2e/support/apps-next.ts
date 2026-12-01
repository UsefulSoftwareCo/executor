import { Effect, Exit, FileSystem, Ref, Schema, Scope } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer } from "node:net";

export const packageDir = "packages/apps-next";
export const workerdBin = `${packageDir}/node_modules/.bin/workerd`;

export const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

export const Prepared = Schema.Struct({
  config: Schema.String,
  app: Schema.Struct({ bytes: Schema.Number, ms: Schema.Number, effectVersion: Schema.String }),
});

export interface Init {
  readonly method?: "GET" | "POST";
  readonly headers?: Record<string, string>;
  readonly body?: string;
}
export const attempt = (url: string, init: Init = {}) =>
  Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) =>
    client.execute(
      HttpClientRequest.make(init.method ?? "GET")(url, { headers: init.headers ?? {} }).pipe(
        init.body === undefined
          ? (r) => r
          : HttpClientRequest.bodyText(init.body, "application/json"),
      ),
    ),
  );
export const request = (url: string, init: Init = {}) => Effect.orDie(attempt(url, init));
export const json = (
  url: string,
  init?: Init,
): Effect.Effect<unknown, never, HttpClient.HttpClient> =>
  Effect.flatMap(request(url, init), (response) => Effect.orDie(response.json));

export interface McpResult {
  readonly resultType: string;
  readonly isError: boolean;
  readonly structuredContent: unknown;
  readonly content: ReadonlyArray<{ readonly type: string; readonly text: string }>;
  readonly tools: ReadonlyArray<{ readonly name: string }>;
  readonly ttlMs: number;
  readonly cacheScope: string;
  readonly supportedVersions: ReadonlyArray<string>;
  readonly instructions: string;
  readonly capabilities: { readonly tools: unknown; readonly events?: unknown };
  readonly events: ReadonlyArray<unknown>;
  readonly skills: ReadonlyArray<{
    readonly uri: string;
    readonly frontmatter: { readonly name: string };
  }>;
  readonly contents: ReadonlyArray<{ readonly text: string }>;
  readonly inputRequests: {
    readonly q0: { readonly method: string; readonly params: { readonly message: string } };
  };
  readonly requestState: string;
}

export interface McpReply {
  readonly result: McpResult;
  readonly error: { readonly code: number; readonly message: string };
}

export interface StartFailure {
  readonly reason: string;
  readonly message: string;
  readonly settings: ReadonlyArray<string>;
}

export interface AppStatus {
  readonly inFlight: boolean;
  readonly openCalls: number;
  readonly reasons: ReadonlyArray<string>;
  readonly next: number | null;
  readonly askAgainAt: number | null;
  readonly failure: StartFailure | null;
  readonly databaseBytes: number | null;
  readonly isolate: string;
  readonly parked: ReadonlyArray<{
    readonly kind: string;
    readonly name: string;
    readonly runs: number;
  }>;
}

export interface AppDescription {
  readonly contractVersion: number;
  readonly effectVersion: string;
  readonly unknownReason: string | null;
  readonly mcp: unknown;
  readonly scheduledJobs: ReadonlyArray<{
    readonly name: string;
    readonly calculateNextRunFromPrevious: boolean;
  }>;
  readonly accounts: unknown;
  readonly publicPaths: ReadonlyArray<string>;
  readonly http: { readonly firstResponseMs: number | null };
  readonly hooks?: { readonly onLink: number; readonly onUnlink: number };
  readonly startFailure: StartFailure | null;
}

export interface HostReply<A> {
  readonly value: A;
}
export const now = Effect.clockWith((clock) => clock.currentTimeMillis);

export interface Server {
  readonly origin: string;
  readonly bundle: typeof Prepared.Type.app;
  readonly killAndRestart: (downMs: number) => Effect.Effect<void>;
  readonly ensureUp: Effect.Effect<void>;
  readonly redeployOverSameStorage: (appDir: string) => Effect.Effect<void>;
  readonly memory: {
    readonly resetPeak: Effect.Effect<number>;
    readonly peak: Effect.Effect<number>;
  };
}

export const serve = (appDir: string, buildEnv: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const client = yield* HttpClient.HttpClient;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "apps-next-" });
    const port = yield* freePort;
    const origin = `http://127.0.0.1:${port}`;
    const build = (dir: string) =>
      spawner.string(
        ChildProcess.make(
          "node",
          [`${packageDir}/testing/prepare.ts`, directory, String(port), dir],
          { env: buildEnv, extendEnv: true },
        ),
      );
    const output = yield* build(appDir);
    const prepared = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Prepared))(
      output.trim().split("\n").at(-1),
    );
    const answers = attempt(`${origin}/__host/state`).pipe(
      Effect.timeout("2 seconds"),
      Effect.map((response) => response.status === 200),
      Effect.catch(() => Effect.succeed(false)),
      Effect.provideService(HttpClient.HttpClient, client),
    );
    const current = yield* Ref.make<
      | { readonly scope: Scope.Closeable; readonly handle: ChildProcessSpawner.ChildProcessHandle }
      | undefined
    >(undefined);
    const pid = yield* Ref.make<number | undefined>(undefined);
    const running = Effect.flatMap(Ref.get(current), (process) =>
      process === undefined
        ? Effect.succeed(false)
        : Effect.orElseSucceed(process.handle.isRunning, () => false),
    );
    const ready = Effect.gen(function* () {
      const deadline = (yield* now) + 60_000;
      while ((yield* now) < deadline) {
        if (!(yield* running)) {
          const log = yield* Effect.orElseSucceed(
            fs.readFileString(`${directory}/workerd.log`),
            () => "",
          );
          return yield* Effect.die(
            new Error(`workerd exited while starting:\n${log.slice(-2_000)}`),
          );
        }
        if (yield* answers) return;
        yield* Effect.sleep("100 millis");
      }
      return yield* Effect.die(new Error("workerd did not answer within 60 seconds"));
    });
    const start = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const handle = yield* spawner
        .spawn(
          ChildProcess.make("sh", [
            "-c",
            `exec "$0" serve "$1" --experimental >> "$2/workerd.log" 2>&1`,
            workerdBin,
            prepared.config,
            directory,
          ]),
        )
        .pipe(Scope.provide(scope), Effect.orDie);
      yield* Ref.set(pid, handle.pid);
      yield* Ref.set(current, { scope, handle });
      yield* ready;
    });
    const stop = Effect.gen(function* () {
      const process = yield* Ref.getAndSet(current, undefined);
      if (process === undefined) return;
      yield* Scope.close(process.scope, Exit.void);
      const deadline = (yield* now) + 15_000;
      while (
        (yield* Effect.orElseSucceed(process.handle.isRunning, () => false)) &&
        (yield* now) < deadline
      ) {
        yield* Effect.sleep("50 millis");
      }
      if (yield* Effect.orElseSucceed(process.handle.isRunning, () => false)) {
        yield* Effect.orElseSucceed(
          process.handle.kill({ killSignal: "SIGKILL" }),
          () => undefined,
        );
      }
    });
    yield* Effect.addFinalizer(() => stop);
    yield* start;
    const status = (field: string) =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(`/proc/${yield* Ref.get(pid)}/status`);
        const kb = new RegExp(`^${field}:\\s+(\\d+) kB`, "mu").exec(text)?.[1];
        if (kb === undefined) return yield* Effect.die(new Error(`no ${field} in /proc status`));
        return Number(kb) * 1024;
      }).pipe(Effect.orDie);
    return {
      origin,
      bundle: prepared.app,
      ensureUp: Effect.gen(function* () {
        if ((yield* running) && (yield* answers)) return;
        yield* stop;
        yield* start;
      }),
      killAndRestart: (downMs: number) =>
        Effect.gen(function* () {
          yield* stop;
          yield* Effect.sleep(downMs);
          yield* start;
        }),
      memory: {
        resetPeak: Effect.andThen(
          Effect.flatMap(Ref.get(pid), (id) =>
            Effect.orDie(fs.writeFileString(`/proc/${id}/clear_refs`, "5")),
          ),
          status("VmRSS"),
        ),
        peak: status("VmHWM"),
      },
      redeployOverSameStorage: (dir: string) =>
        Effect.gen(function* () {
          yield* stop;
          yield* Effect.orDie(build(dir));
          yield* start;
        }),
    } satisfies Server;
  });
