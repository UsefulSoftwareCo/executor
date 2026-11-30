import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("an app's built code", (it) => {
  it.effect(
    "is refused at deploy over the 64 MiB a loaded Worker may hold, and accepted at it",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/code-size.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          limit: 67_108_864,
          small: null,
          multibyte: 2,
          jsonModule: 10,
          atLimitBytes: 67_108_864,
          atLimit: null,
          overLimit:
            "The app's built code is 67108865 bytes; a loaded Worker may be at most 67108864 bytes (64 MiB). Move large data out of the code, into files or the database.",
        });
      }),
  );
});
