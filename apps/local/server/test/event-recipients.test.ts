import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  accountsFor,
  home,
  recipientsOf,
  relayedRecipientsOf,
  relaysAcrossRenewals,
  work,
} from "../testing/event-recipients.ts";
import declarations from "./event-recipients.verifies.ts";

tests(declarations, {
  "events-reach-clients-by-account": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* recipientsOf([])).toEqual([
          "everything",
          "the app itself",
          "the app itself and work",
          "the whole app",
        ]);
        expect(yield* recipientsOf([work])).toEqual([
          "everything",
          "the app itself and work",
          "the whole app",
          "work",
          "work and home",
          "work, and home apart",
          "work, events only",
        ]);
        expect(yield* recipientsOf([work, home])).toEqual([
          "everything",
          "the whole app",
          "work and home",
        ]);
      }),
    { runs: 1 },
  ),
  "relayed-events-name-accounts": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* relayedRecipientsOf(accountsFor)).toEqual([
          "everything",
          "home",
          "the app itself",
          "the app itself and work",
          "the whole app",
          "work",
          "work and home",
          "work, events only",
        ]);
        expect(yield* relayedRecipientsOf(() => [home])).toEqual([
          "everything",
          "home",
          "the whole app",
          "work and home",
          "work, and home apart",
        ]);
        expect(
          yield* relaysAcrossRenewals([
            { accounts: [] },
            { accounts: [home] },
            { accounts: [work] },
            { accounts: [work], secret: 8 },
          ]),
        ).toEqual({
          taken: [
            ["accepted"],
            ["signature", "accepted"],
            ["signature", "signature", "accepted"],
            ["signature", "signature", "accepted", "accepted"],
          ],
          delivered: 3,
        });
      }),
    { runs: 1 },
  ),
});
