import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect } from "effect";
import { runCopy } from "../src/implementation/patched-copy.ts";

NodeRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      yield* Console.log(yield* runCopy("a-test.its-break"));
      process.stdin.resume();
      return yield* Effect.never;
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
