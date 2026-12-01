import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("app host page store on disk", (it) => {
  it.effect(
    "a retention that keeps a build whose page is still being written, run after its first file is staged, leaves the page whole once it is published, and still removes a build it does not keep",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/page-staging.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          retention: "Success",
          published: "Success",
          manifest: true,
          index: "publishing",
          held: "held",
          kept: "kept",
          retired: null,
        });
      }),
  );
});
