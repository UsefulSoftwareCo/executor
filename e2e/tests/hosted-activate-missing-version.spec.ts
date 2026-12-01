import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("Hosted activation", (it) => {
  it.effect(
    "activating a version an app does not have answers VersionNotFound, as the base does, even when the read that looks for the app host's deployment fails",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["apps/hosted/server/testing/activate-missing-version.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          tag: "VersionNotFound",
          status: null,
          reads: ["source", "list"],
        });
      }),
  );
});
