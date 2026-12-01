import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })(
  "Cloud's method on Api that answers an app's own settings and tokens",
  (it) => {
    it.effect(
      "refuses a call without the platform secret, or with a wrong one, before it builds anything, and answers only with the secret",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["apps/hosted/cloud/testing/apps-host-accounts-rpc.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          const refused = { status: 401, body: "", builtProduct: false, answered: false };
          expect(observed).toEqual({
            missing: refused,
            wrong: refused,
            prefix: refused,
            right: { status: 200, body: "settings", builtProduct: true, answered: true },
            recordStartingBackgroundWork: { status: 200, body: "recorded", background: true },
          });
        }),
    );
  },
);
