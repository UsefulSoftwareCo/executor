import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { relayedCalls } from "../testing/relayed-events.ts";
import declarations from "./relayed-events.verifies.ts";

const pins = { by: "grant_1", accounts: ["acc_work"] };

tests(declarations, {
  "subscribes-with-the-client-s-accounts": property(
    {},
    () =>
      Effect.gen(function* () {
        const methods = ["events/list", "events/subscribe", "events/unsubscribe"];
        const asked = ["note.added", "note.added"];
        expect(yield* relayedCalls(pins)).toEqual({
          calls: methods.map((method) => ({ method, kind: "tool", pins })),
          kept: ["acc_work"],
          asked,
        });
        expect(yield* relayedCalls(undefined)).toEqual({
          calls: methods.map((method) => ({ method, kind: "internal", pins: undefined })),
          kept: undefined,
          asked,
        });
      }),
    { runs: 1 },
  ),
});
