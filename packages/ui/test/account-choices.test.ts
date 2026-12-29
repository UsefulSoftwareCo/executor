import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AccountId, ProviderId } from "@executor-js/sdk/contracts";
import { Effect } from "effect";
import { requirementChoices } from "../src/contracts/app-accounts.ts";
import declarations from "./account-choices.verifies.ts";

const current = ProviderId.make("prv_current");
const account = (id: string, provider = current) => ({ id: AccountId.make(id), provider });
const fits = account("acc_fits");
const other = account("acc_other");
const outdated = account("acc_outdated", ProviderId.make("prv_earlier"));

tests(declarations, {
  "outdated-links-can-be-unlinked": property(
    {},
    () =>
      Effect.sync(() => {
        const choices = [
          { account: fits, linked: true },
          { account: other, linked: false },
        ];
        const listed = (linked: readonly (typeof fits)[]) =>
          requirementChoices({ provider: current }, choices, linked);
        expect(listed([outdated, fits])).toEqual([...choices, { account: outdated, linked: true }]);
        expect(listed([fits])).toEqual(choices);
        expect(listed([fits, account("acc_just_unlinked")])).toEqual(choices);
        expect(requirementChoices({ provider: current }, [], [outdated])).toEqual([
          { account: outdated, linked: true },
        ]);
      }),
    { runs: 1 },
  ),
});
