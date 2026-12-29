import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { organizationWithWebhooks } from "../testing/organization-removal.ts";
import declarations from "./organization-removal.verifies.ts";

tests(declarations, {
  "webhooks-removed-by-hand-count-as-finished": property(
    {},
    () =>
      Effect.gen(function* () {
        const { preview, remove, apps } = yield* organizationWithWebhooks([
          { status: "active", byHand: true },
          { status: "setup-required", byHand: true },
          { status: "disabled", byHand: false },
          { status: "stopped", byHand: false },
        ]);
        expect(yield* preview).toMatchObject({ apps: 2, webhooks: 3 });
        const removed = yield* Effect.exit(remove);
        expect({ removed: removed._tag, apps: yield* apps }).toEqual({
          removed: "Success",
          apps: 0,
        });
      }),
    { runs: 1 },
  ),
});
