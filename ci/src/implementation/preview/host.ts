import { closeSync, writeSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { startLocal } from "@executor-js/lab";
import { Deferred, Effect, FileSystem, Option, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type HostReady,
  PreviewFailed,
  type PreviewSettings,
  type Surface,
  surfaces,
  unitName,
} from "../../contracts/preview.ts";
import { opencodeEnvironment, readApiKey, writeAgentConfigs } from "./agents.ts";
import { diceAppName, diceAppSource } from "./dice-app.ts";
import { startGateway } from "./gateway.ts";
import { previewLayout } from "./layout.ts";
import { type ModelAccess, readModelAccess } from "./model.ts";
import { run, runChecked } from "./run.ts";
import { toolPath } from "./tools.ts";

export interface HostOptions {
  readonly name: string;
  readonly checkout: string;
  readonly hostname: string;
  readonly owner: string;
  readonly tailnet: Readonly<Record<Surface, number>>;
  readonly build: boolean;
  readonly settings: PreviewSettings;
}

const readyChannel = 3;

const announce = (event: unknown) =>
  Effect.sync(() => {
    writeSync(readyChannel, `${JSON.stringify(event)}\n`);
    closeSync(readyChannel);
  });

const freePort = Effect.callback<number, PreviewFailed>((resume) => {
  const server = net.createServer();
  server.once("error", (error) =>
    resume(Effect.fail(new PreviewFailed({ step: "free port", detail: error.message }))),
  );
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const timed = <A, E, R>(
  timings: Record<string, number>,
  step: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const started = Date.now();
    const result = yield* effect;
    timings[step] = (Date.now() - started) / 1000;
    yield* Effect.logInfo(`${step} took ${timings[step]}s`);
    return result;
  });

const AppList = Schema.Array(Schema.Struct({ slug: Schema.String }));
const Created = Schema.Struct({ id: Schema.String });

const build = (checkout: string, logFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const steps: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
      ["bun install", ["install", "--frozen-lockfile"]],
      ["apps:build", ["run", "apps:build"]],
      ["telemetry:build", ["run", "telemetry:build"]],
      ["web:build", ["run", "web:build"]],
    ];
    for (const [step, args] of steps) {
      const result = yield* run("bun", args, { cwd: checkout });
      yield* fs
        .writeFileString(
          logFile,
          `\n## ${step} (exit ${result.code})\n${result.stdout}${result.stderr}`,
          {
            flag: "a",
          },
        )
        .pipe(Effect.ignore);
      if (result.code !== 0)
        return yield* new PreviewFailed({ step, detail: `exit ${result.code}; see ${logFile}` });
    }
  });

const seedDice = (
  checkout: string,
  url: string,
  key: Redacted.Redacted<string>,
  directory: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cli = (args: ReadonlyArray<string>) =>
      runChecked(
        `executor apps ${args[0]}`,
        "node",
        [join(checkout, "apps/local/server/src/bin.ts"), "apps", ...args, "--host", url],
        { cwd: checkout, env: { EXECUTOR_API_KEY: key, EXECUTOR_NO_UPDATE_CHECK: "1" } },
      );
    const listed = yield* cli(["list"]);
    const apps = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AppList))(
      listed.stdout,
    ).pipe(
      Effect.mapError(
        () => new PreviewFailed({ step: "seed", detail: "apps list printed no list" }),
      ),
    );
    if (apps.some((app) => app.slug === "dice")) return apps.map((app) => app.slug);
    const framework = yield* cli(["framework"]);
    const version = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
    )(framework.stdout).pipe(
      Effect.mapError(() => new PreviewFailed({ step: "seed", detail: "no framework version" })),
    );
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFileString(join(directory, "index.ts"), diceAppSource);
    yield* fs.writeFileString(
      join(directory, "package.json"),
      `${JSON.stringify({ name: "dice", private: true, type: "module", dependencies: { apps: version.version } }, null, 2)}\n`,
    );
    const created = yield* cli(["create", "--name", diceAppName, "--files", directory]);
    const app = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(
      created.stdout,
    ).pipe(
      Effect.mapError(
        () => new PreviewFailed({ step: "seed", detail: "create printed no app id" }),
      ),
    );
    yield* cli(["deploy", "--app", app.id, "--files", directory]);
    return [...apps.map((entry) => entry.slug), "dice"];
  });

const tmuxConfig = `set -g mouse on
set -g history-limit 50000
set -g window-size latest
set -g default-terminal "tmux-256color"
set -s escape-time 0
set -g status-style "bg=colour236,fg=colour250"
set -g status-right ""
set -g remain-on-exit on
set-hook -g pane-died "respawn-pane -k"
`;

const drain = (stream: Stream.Stream<Uint8Array, unknown>, logFile: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* stream.pipe(
      Stream.runForEach((chunk) => fs.writeFile(logFile, chunk, { flag: "a" }).pipe(Effect.ignore)),
      Effect.ignore,
      Effect.forkScoped,
    );
  });

const waitForLine = (
  stream: Stream.Stream<Uint8Array, unknown>,
  matches: (line: string) => boolean,
  logFile: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const found = yield* Deferred.make<void>();
    yield* stream.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach((line) =>
        fs
          .writeFileString(logFile, `${line}\n`, { flag: "a" })
          .pipe(
            Effect.ignore,
            Effect.andThen(matches(line) ? Deferred.succeed(found, undefined) : Effect.void),
          ),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    return Deferred.await(found);
  });

export const runHost = (options: HostOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const layout = previewLayout(options.settings.stateRoot, options.name);
    const timings: Record<string, number> = {};
    const logs = (file: string) => join(layout.logs, file);
    yield* fs.makeDirectory(layout.logs, { recursive: true, mode: 0o700 });
    const deadline = <A, E, R>(step: string, seconds: number, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: `${seconds} seconds`,
          orElse: () =>
            Effect.fail(new PreviewFailed({ step, detail: `no answer within ${seconds}s` })),
        }),
      );

    if (options.build) yield* timed(timings, "build", build(options.checkout, logs("build.log")));

    const appOrigin = `https://${options.hostname}:${options.tailnet.app}`;
    const local = yield* timed(
      timings,
      "local",
      startLocal({
        checkout: options.checkout,
        dataDirectory: layout.data,
        logFile: logs("local.log"),
        browserOrigin: appOrigin,
      }),
    ).pipe(Effect.mapError((error) => new PreviewFailed({ step: "local", detail: error.message })));
    const key = yield* readApiKey(local.apiKeyFile);

    const apps = yield* timed(
      timings,
      "seed",
      seedDice(options.checkout, local.url, key, join(layout.seed, "dice")),
    );

    const access = yield* readModelAccess(options.settings.modelSettings).pipe(
      Effect.catch(() => Effect.succeed(Option.none<ModelAccess>())),
    );
    yield* writeAgentConfigs({
      layout,
      mcpUrl: local.mcpUrl,
      claudeModel: Option.getOrUndefined(
        Option.flatMap(access, (a) => Option.fromNullishOr(a.claudeModel)),
      ),
      opencodeModel: options.settings.opencodeModel,
    });

    const opencodePort = yield* freePort;
    const opencodePassword = Redacted.make(randomHex(24));
    yield* timed(
      timings,
      "opencode",
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(
            toolPath("opencode"),
            ["web", "--hostname", "127.0.0.1", "--port", String(opencodePort)],
            {
              cwd: layout.work,
              extendEnv: true,
              env: {
                ...opencodeEnvironment(layout, key, access),
                OPENCODE_SERVER_PASSWORD: opencodePassword,
              },
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
              killSignal: "SIGTERM",
              forceKillAfter: "5 seconds",
            },
          ),
        );
        yield* drain(child.stdout, logs("opencode.log"));
        const listening = yield* waitForLine(
          child.stderr,
          (line) => line.includes(`127.0.0.1:${opencodePort}`),
          logs("opencode.log"),
        );
        yield* deadline(
          "opencode",
          60,
          listening.pipe(
            Effect.raceFirst(
              child.exitCode.pipe(
                Effect.flatMap((code) =>
                  Effect.fail(
                    new PreviewFailed({ step: "opencode", detail: `exited with ${code}` }),
                  ),
                ),
              ),
            ),
          ),
        );
      }),
    ).pipe(
      Effect.mapError((error) =>
        Schema.is(PreviewFailed)(error)
          ? error
          : new PreviewFailed({ step: "opencode", detail: error.message }),
      ),
    );

    const tmuxSocket = unitName(options.name);
    const tmux = (args: ReadonlyArray<string>) =>
      runChecked(`tmux ${args[0]}`, "tmux", ["-L", tmuxSocket, "-f", layout.tmuxConfig, ...args]);
    yield* fs.writeFileString(layout.tmuxConfig, tmuxConfig);
    yield* Effect.addFinalizer(() => tmux(["kill-server"]).pipe(Effect.ignore));
    yield* timed(
      timings,
      "claude",
      tmux([
        "new-session",
        "-d",
        "-s",
        "claude",
        "-x",
        "120",
        "-y",
        "40",
        "-c",
        layout.work,
        `node ${join(options.checkout, "ci/src/cli.ts")} preview agent claude --name ${options.name}`,
      ]),
    );

    const terminalSocket = layout.terminalSocket;
    yield* timed(
      timings,
      "ttyd",
      Effect.gen(function* () {
        yield* fs.remove(terminalSocket, { force: true });
        const child = yield* spawner.spawn(
          ChildProcess.make(
            toolPath("ttyd"),
            [
              "-i",
              terminalSocket,
              "-W",
              "-t",
              "rendererType=dom",
              "-t",
              "fontSize=15",
              "-t",
              "disableLeaveAlert=true",
              "-t",
              `titleFixed=${options.name} · Claude Code`,
              "tmux",
              "-L",
              tmuxSocket,
              "attach-session",
              "-t",
              "claude",
            ],
            {
              cwd: layout.work,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
              killSignal: "SIGTERM",
              forceKillAfter: "5 seconds",
            },
          ),
        );
        yield* drain(child.stdout, logs("ttyd.log"));
        const listening = yield* waitForLine(
          child.stderr,
          (line) => line.includes("Listening on"),
          logs("ttyd.log"),
        );
        yield* deadline("ttyd", 30, listening);
      }),
    ).pipe(
      Effect.mapError((error) =>
        Schema.is(PreviewFailed)(error)
          ? error
          : new PreviewFailed({ step: "ttyd", detail: error.message }),
      ),
    );

    const links = Object.fromEntries(
      surfaces.map((surface) => [
        surface,
        `https://${options.hostname}:${options.tailnet[surface]}`,
      ]),
    ) as Record<Surface, string>;
    const services = yield* Effect.context<FileSystem.FileSystem>();
    const startedAt = new Date().toISOString();
    const loopback = yield* startGateway({
      name: options.name,
      owner: options.owner,
      links,
      upstream: {
        app: { kind: "tcp", port: Number(new URL(local.url).port) },
        terminal: { kind: "unix", socketPath: terminalSocket },
        opencode: {
          kind: "tcp",
          port: opencodePort,
          authorization: `Basic ${Buffer.from(`opencode:${Redacted.value(opencodePassword)}`).toString("base64")}`,
        },
      },
      signInLink: () =>
        Effect.runPromiseWith(services)(local.signInLink.pipe(Effect.map(Redacted.value))),
      summary: () => [
        ["Checkout", options.checkout],
        ["Apps", apps.join(", ")],
        ["MCP tools", local.tools.join(", ")],
        ["Started", startedAt],
      ],
    });

    const ready: HostReady = {
      event: "ready",
      loopback,
      pid: process.pid,
      localUrl: local.url,
      tools: local.tools,
      apps,
      timings,
    };
    yield* announce(ready);
    yield* Effect.logInfo(`Preview ${options.name} ready`);
    return yield* Effect.never;
  }).pipe(
    Effect.mapError((error) =>
      Schema.is(PreviewFailed)(error)
        ? error
        : new PreviewFailed({ step: "host", detail: error.message }),
    ),
    Effect.tapError((error) =>
      announce({ event: "failed", step: error.step, detail: error.message }).pipe(Effect.ignore),
    ),
  );
