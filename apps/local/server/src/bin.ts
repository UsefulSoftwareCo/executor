#!/usr/bin/env node
import {
  describeAppFailure,
  encodeAppFailure,
  loadModule,
  McpCommandFailed,
  renderAppFailure,
} from "@executor-js/app-management/cli";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Console, Effect, References, Runtime, Schema } from "effect";
import { CliError, CliOutput, Command } from "effect/cli";
import { cli, entry, explained } from "./implementation/cli.ts";
import { commandPresenter } from "./implementation/command-presenter.ts";
import { processOutput } from "./implementation/process-output.ts";

NodeRuntime.runMain(
  Command.run(cli, { version: process.env.EXECUTOR_BUILD_VERSION ?? "0.0.0-dev" }).pipe(
    Effect.scoped,
    Effect.raceFirst(processOutput.closed),
    Effect.catch((raised) => {
      if (CliError.isCliError(raised)) return Effect.fail(raised);
      const speaksMcp = Schema.is(McpCommandFailed)(raised);
      const error = speaksMcp ? raised.failure : raised;
      return Effect.gen(function* () {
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
        if (failure !== undefined && !speaksMcp && !process.stdout.isTTY)
          yield* Console.log(encodeAppFailure(failure));
        yield* Effect.sync(() => {
          process.exitCode = 1;
        });
      });
    }),
    Effect.tapCause((cause) =>
      Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
        ? Effect.void
        : Effect.logError(cause).pipe(Effect.provideService(References.LogToStderr, true)),
    ),
    Effect.provideService(CliOutput.Presenter, commandPresenter),
    Effect.provideService(Console.Console, processOutput.console),
    Effect.provide(NodeServices.layer),
  ),
  { disableErrorReporting: true, teardown: processOutput.teardown },
);
