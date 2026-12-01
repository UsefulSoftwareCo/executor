import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

layer(NodeServices.layer, { excludeTestServices: true })(
  "An account event whose ring never reached the app host",
  (it) => {
    it.effect(
      "stays pending untried after its ring fails, is listed as waiting once overdue, and is rung again and delivered by the overdue sweep, which skips a delivery in flight",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["packages/apps-host/testing/overdue-events.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(observed).toEqual({
            afterLostRing: {
              wakes: [{ app: "lost", answered: false }],
              state: { state: "pending", attempts: 0 },
              waitingBeforeOverdue: 0,
            },
            waiting: [
              { id: true, state: "pending", attempts: 0, error: null, lastAttemptAt: null },
            ],
            inFlightListed: 0,
            ringed: ["lost"],
            sweptWakes: [{ app: "lost", answered: true }],
            dueHoldsLost: true,
            started: { deliver: true },
            delivered: { state: "delivered", attempts: 1 },
            afterDelivery: { ringed: [], wakes: 0, listed: 0 },
          });
        }),
    );
  },
);
