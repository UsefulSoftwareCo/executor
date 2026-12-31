import { appsCommand, loadModule, LocalServerUnavailable } from "@executor-js/app-management/cli";
import { toolCommands } from "@executor-js/app-management/tools-cli";
import { Config, Console, Effect, Option, Schema } from "effect";
import { CliError, Command } from "effect/cli";
import {
  ServiceFailed,
  ServiceSettingInvalid,
  serviceCommand,
  serviceGetCommand,
  servicePairCommand,
  serviceRestartCommand,
  serviceRotateKeyCommand,
  serviceSetCommand,
  serviceStartCommand,
  serviceStatusCommand,
  serviceStopCommand,
  serviceUnsetCommand,
} from "../contracts/service.ts";
import {
  CommandReviewRefused,
  localCommandsCommand,
  PairFailed,
  executorCommand,
  serveCommand,
  UpgradeFailed,
  upgradeCommand,
} from "../contracts/startup.ts";
import { LocalConfigurationError } from "../contracts/auth.ts";
import { exitLine } from "./exit-line.ts";
import { processOutput } from "./process-output.ts";

const loaded = <M, A, E, R>(
  load: () => Promise<M>,
  run: (module: M) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => Effect.flatMap(Effect.promise(load), run);
const launcher = () => import("./launcher.ts");
const serverProcess = () => import("./server-process.ts");
const settings = () => import("./service-settings.ts");
const bootstrap = () => import("./bootstrap.ts");
const pairing = () => import("./pair.ts");
const review = () => import("./command-review.ts");
const upgrader = () => import("./upgrade.ts");

export const entry = process.env.EXECUTOR_LAUNCHER ?? process.argv[1];
const launcherNode =
  process.env.EXECUTOR_LAUNCHER_NODE ??
  (process.versions.bun === undefined ? process.versions.node : undefined);
export const explained = Schema.is(
  Schema.Union([
    CommandReviewRefused,
    LocalConfigurationError,
    PairFailed,
    UpgradeFailed,
    ServiceFailed,
    ServiceSettingInvalid,
  ]),
);

const localServer = Effect.gen(function* () {
  const supplied = yield* Config.Redacted("EXECUTOR_API_KEY").pipe(Config.option);
  const [{ ensure, standalone }, { readSettings, serviceDirectory }] = yield* loadModule(
    "the local server client",
    () => Promise.all([import("./service-client.ts"), import("./service-files.ts")]),
  );
  const directory = yield* serviceDirectory;
  const service =
    (yield* readSettings(directory)).disabled === true
      ? yield* standalone
      : yield* ensure(directory, { version: "ignore" });
  return { url: service.url, token: Option.getOrElse(supplied, () => service.password) };
}).pipe(
  Effect.mapError((error) =>
    explained(error) ? new LocalServerUnavailable({ message: error.message }) : error,
  ),
);

export const cli = executorCommand.pipe(
  Command.withHandler((options) =>
    loaded(launcher, ({ launch }) => processOutput.serve(launch(options, process.platform, entry))),
  ),
  Command.withSubcommands([
    appsCommand(localServer),
    ...toolCommands(process.platform, localServer),
    serveCommand.pipe(
      Command.withHandler(({ service, stdio }) =>
        Effect.gen(function* () {
          if (service && stdio)
            return yield* new CliError.UserError({ cause: "Use --service or --stdio, not both." });
          if (!service && !stdio) processOutput.last(exitLine);
          const cliMs = Math.round(process.uptime() * 1_000);
          return yield* loaded(serverProcess, ({ serveProcess }) =>
            processOutput.serve(
              serveProcess({
                cliMs,
                mode: service ? "service" : stdio ? "stdio" : "foreground",
                platform: process.platform,
                ...(entry === undefined ? {} : { entry }),
              }),
            ),
          );
        }),
      ),
    ),
    serviceCommand.pipe(
      Command.withSubcommands([
        serviceStartCommand.pipe(
          Command.withHandler(() => loaded(settings, (m) => m.serviceStart)),
        ),
        serviceStopCommand.pipe(Command.withHandler(() => loaded(settings, (m) => m.serviceStop))),
        serviceRestartCommand.pipe(
          Command.withHandler(() => loaded(settings, (m) => m.serviceRestart)),
        ),
        serviceStatusCommand.pipe(
          Command.withHandler(() => loaded(settings, (m) => m.serviceStatus)),
        ),
        serviceGetCommand.pipe(
          Command.withHandler((input) => loaded(settings, (m) => m.serviceGet(input))),
        ),
        serviceSetCommand.pipe(
          Command.withHandler((input) =>
            loaded(settings, (m) => m.serviceSet(process.platform, input)),
          ),
        ),
        serviceUnsetCommand.pipe(
          Command.withHandler((input) =>
            loaded(settings, (m) => m.serviceUnset(process.platform, input)),
          ),
        ),
        servicePairCommand.pipe(Command.withHandler(() => loaded(pairing, (m) => m.pair))),
        serviceRotateKeyCommand.pipe(
          Command.withHandler(() =>
            loaded(bootstrap, (m) => m.rotateApiKey(process.platform)).pipe(
              Effect.andThen(
                Console.log(
                  "Rotated the local API key. Run `executor service restart` to use it, then update clients that used the previous key.",
                ),
              ),
            ),
          ),
        ),
      ]),
    ),
    localCommandsCommand.pipe(Command.withHandler(() => loaded(review, (m) => m.reviewCommands))),
    upgradeCommand.pipe(
      Command.withHandler((options) =>
        loaded(upgrader, ({ upgrade }) =>
          upgrade(options, {
            entry,
            node: launcherNode,
            executable: process.execPath,
            platform: process.platform,
            arch: process.arch,
          }),
        ),
      ),
    ),
  ]),
);
