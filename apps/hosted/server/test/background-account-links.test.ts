import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { hostedAccountLinks } from "../testing/background-account-links.ts";
import declarations from "./background-account-links.verifies.ts";

const outdated = { account: "acc_outdated", provider: "prv_earlier" };
const current = { account: "acc_current", provider: "prv_current" };

tests(declarations, {
  "links-carry-the-stored-provider": property(
    {},
    () =>
      Effect.gen(function* () {
        const { app, ada, chosen } = yield* hostedAccountLinks;
        for (const link of [outdated, current]) {
          expect(app).toContainEqual({ requirement: "team", ...link });
          expect(ada).toContainEqual({ requirement: "own", ...link });
        }
        expect(chosen).toEqual({
          app: { team: ["acc_current", "acc_colleagues"] },
          user: { own: ["acc_current"] },
        });
      }),
    { runs: 1 },
  ),
  "links-leave-out-unusable-accounts": property(
    {},
    () =>
      Effect.gen(function* () {
        const { app, ada } = yield* hostedAccountLinks;
        expect(app.map(({ account }) => account)).toEqual([
          "acc_outdated",
          "acc_current",
          "acc_colleagues",
        ]);
        expect(ada.map(({ account }) => account)).toEqual(["acc_outdated", "acc_current"]);
      }),
    { runs: 1 },
  ),
});
