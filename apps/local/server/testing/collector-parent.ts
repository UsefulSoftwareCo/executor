import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { startCollector } from "../../../../packages/telemetry/src/collector.ts";
import { withHelperGuard } from "../src/node.ts";

const directory = process.argv[2]!;
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const ready = yield* startCollector(directory, {
        executable: `${directory}/executor-collector`,
        viewer: directory,
      });
      yield* ready;
      process.stdout.write("ready\n");
      return yield* Effect.never;
    }),
  ).pipe(withHelperGuard, Effect.provide(NodeServices.layer)),
);
