import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const members = Array.from({ length: 16 }, (_, index) => `user_${index + 1}`);

layer(NodeServices.layer, { excludeTestServices: true })(
  "Replacing the account a member linked",
  (it) => {
    it.effect(
      "delivers the old account's unlink hook before the new account's link hook, for every member replacing at once",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["packages/apps-host/testing/replace-order.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(observed).toEqual({
            replacements: 64,
            reversed: [],
            linked: members.map((member) => `${member} round 4`).sort(),
          });
        }),
    );
  },
);
