import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Layer, Schema } from "effect";
import { CliError, Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { BuildRefused } from "../implementation/proof-build.ts";
import { GitFailed } from "../implementation/proof-git.ts";
import { GithubFailed } from "../implementation/proof-github.ts";
import { PublishFailed } from "../implementation/proof-publish.ts";
import { gateCommand } from "../implementation/gate/commands.ts";
import { ForgeFailed } from "../implementation/gate/forge.ts";

const Explained = Schema.Union([BuildRefused, GitFailed, GithubFailed, PublishFailed, ForgeFailed]);

NodeRuntime.runMain(
  Command.run(gateCommand, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    Effect.catch((error) => {
      if (CliError.isCliError(error)) return Effect.fail(error);
      const message = Schema.is(Explained)(error) ? error.message : String(error);
      return Console.error(message).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        ),
      );
    }),
  ),
);
