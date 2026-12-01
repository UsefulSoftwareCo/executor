import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })(
  "an app's files on the self-host disk service",
  (it) => {
    it.effect(
      "a rename or copy onto the file itself, however it is spelled, keeps the file and answers success, a copy past the app's quota is refused, and removing an app's files fails when the disk refuses",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["packages/apps-host/testing/disk-files.ts"]),
          );
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(seen).toEqual({
            removalFailed: true,
            keptAfterRefusal: "kept",
            copyPastQuota: {
              ok: false,
              error: {
                reason: "TooLarge",
                message: "Copying /twelve.txt would take the app's files past 20 bytes.",
              },
            },
            ontoItself: { ok: true, value: null },
            ontoItselfText: "hello",
            ontoItselfSpelled: { ok: true, value: null },
            ontoItselfSpelledText: "spelled",
            copyOntoItself: { ok: true, value: null },
            copyOntoItselfText: "copied",
          });
        }),
    );
  },
);
