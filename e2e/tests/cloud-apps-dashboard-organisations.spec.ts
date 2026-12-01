import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const own = (status: number, holdsA: boolean, holdsB: boolean) => ({
  status,
  holdsA,
  holdsB,
  builtExecutor: true,
  ownScope: true,
});

layer(NodeServices.layer, { excludeTestServices: true })(
  "Cloud's apps-host dashboard route on Api, two organisations through one built layer",
  (it) => {
    it.effect(
      "each organisation reads and writes only its own app's settings and accounts, the other's are refused, and no request runs on an executor another request built",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", [
              "apps/hosted/cloud/testing/apps-host-dashboard-organisations.ts",
            ]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(observed).toEqual({
            steps: {
              aReadsOwnSettings: own(200, true, false),
              bReadsOwnSettings: own(200, false, true),
              bReadsOwnAccounts: own(200, false, false),
              bReadsASettings: own(403, false, false),
              bWritesOwnSetting: own(200, false, false),
              aReadsOwnSettingsAgain: own(200, true, false),
              bWritesASetting: own(403, false, false),
            },
            stored: { a: "zone-alpha", b: "zone-bravo-2" },
            settingsChanged: ["b"],
            executorBuilds: 7,
            executorBuildsInARequestScope: 7,
          });
        }),
    );
  },
);
