import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })(
  "Cloud's apps-host dashboard route on Api",
  (it) => {
    it.effect(
      "builds each request's executor in that request's own scope, so no two requests share its database connections",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["apps/hosted/cloud/testing/apps-host-dashboard-scope.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(observed).toEqual({
            statuses: [503, 503],
            executorBuiltIn: [true, true],
            sharedAcrossRequests: false,
          });
        }),
    );
  },
);
