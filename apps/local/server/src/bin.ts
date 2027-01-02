#!/usr/bin/env node
import {
  CliModuleUnavailable,
  loadModule,
  relayModule,
} from "@executor-js/app-management/load-module";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Console, Effect, Runtime, Schema } from "effect";
import { CliError, Command } from "effect/cli";
import { onlyRelays } from "./implementation/only-relays.ts";
import { reachThisComputerDirectly } from "./implementation/own-requests.ts";
import { processOutput } from "./implementation/process-output.ts";

reachThisComputerDirectly();

const version = { version: process.env.EXECUTOR_BUILD_VERSION ?? "0.0.0-dev" };
const wholeCli = loadModule("its commands", () => import("./implementation/cli.ts"));
const command = onlyRelays(process.argv.slice(2))
  ? loadModule(relayModule, () => import("./implementation/mcp-cli.ts")).pipe(
      Effect.flatMap(({ cli }) => Command.run(cli, version)),
    )
  : Effect.flatMap(wholeCli, ({ cli }) => Command.run(cli, version));

const reportUnavailable = ({ message }: CliModuleUnavailable) =>
  Console.error(`Error: ${message}`).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

NodeRuntime.runMain(
  command.pipe(
    Effect.scoped,
    Effect.raceFirst(processOutput.closed),
    Effect.catch((error) => {
      if (CliError.isCliError(error)) return Effect.fail(error);
      if (Schema.is(CliModuleUnavailable)(error) && error.module === relayModule)
        return reportUnavailable(error);
      return Effect.gen(function* () {
        const { describeAppFailure, encodeAppFailure, renderAppFailure } = yield* loadModule(
          "its error messages",
          () => import("@executor-js/app-management/cli"),
        );
        const { entry, explained } = yield* wholeCli;
        const described = explained(error) ? undefined : yield* describeAppFailure(error);
        const update =
          described === undefined
            ? undefined
            : yield* loadModule(
                "the update check",
                () => import("./implementation/update-notice.ts"),
              ).pipe(
                Effect.flatMap(({ outdatedCli }) => outdatedCli(entry)),
                Effect.orElseSucceed(() => undefined),
              );
        const failure =
          described === undefined || update === undefined ? described : { ...described, update };
        yield* Console.error(
          explained(error)
            ? error.message
            : failure === undefined
              ? "Executor could not start. Check the configured keys and whether the port is already in use."
              : renderAppFailure(failure),
        );
        if (failure !== undefined && !process.stdout.isTTY)
          yield* Console.log(encodeAppFailure(failure));
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      }).pipe(Effect.catchTag("CliModuleUnavailable", reportUnavailable));
    }),
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause),
    ),
    Effect.provideService(Console.Console, processOutput.console),
    Effect.provide(NodeServices.layer),
  ),
  { disableErrorReporting: true, teardown: processOutput.teardown },
);
