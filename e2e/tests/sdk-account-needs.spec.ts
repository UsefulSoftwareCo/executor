import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const definition = { name: "Ledger", auth: {} };

layer(NodeServices.layer)("accountNeeds", (it) => {
  it.effect(
    "answers exactly what requirements.accounts says today for an app of today's format, and the declared accounts for a new-format app, only reading",
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* spawner.string(
          ChildProcess.make("node", ["packages/sdk/testing/account-needs.ts"]),
        );
        expect(JSON.parse(output.trim().split("\n").at(-1) ?? "null")).toEqual({
          today: [
            {
              name: "github",
              scope: "user",
              provider: "prv_a",
              definition,
              cardinality: "many",
              health: false,
            },
            {
              name: "team",
              scope: "app",
              provider: "prv_b",
              definition,
              cardinality: "one",
              health: true,
            },
          ],
          todayUnchanged: true,
          todayDeclares: false,
          newFormat: [
            {
              name: "mailbox",
              scope: "user",
              provider: "prv_c",
              definition,
              cardinality: "one",
              health: true,
            },
          ],
          newFormatRequirements: {},
          newFormatDeclares: true,
        });
      }),
  );
});
