import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })("Cloud's memo of app formats", (it) => {
  it.effect(
    "keeps a bounded number of formats, drops the least recently used, forgets a host's format after 30 seconds so a host given to another app is asked again, reports once",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["apps/hosted/cloud/scripts/apps-format-memo.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed).toEqual({
          touched: "apps-host",
          size: 3,
          oldestOut: null,
          keptRecent: "apps-host",
          newest: "apps-host",
          reports: 1,
          beforeExpiry: "apps-host",
          afterExpiry: null,
          sizeAfterExpiry: 0,
        });
      }),
  );
});
