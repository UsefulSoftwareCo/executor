import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { cloudCommand } from "../implementation/cli.ts";

NodeRuntime.runMain(
  Command.run(cloudCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provide(FetchHttpClient.layer),
  ),
);
