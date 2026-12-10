import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { appliedThrough } from "../src/contracts/data-steps-through.ts";
import declarations from "./data-steps-through.verifies.ts";

const contractRebuild = 16;
const appsHostContractRebuildStepName = "16_rebuild_apps_host_on_contract_v2";
const removedNames = new Map([
  [14, "14_public_listing_icons"],
  [15, "15_migrate_public_listings_to_atproto"],
]);
const removed = [...removedNames.keys()];
const nameOf = (number: number) =>
  number === contractRebuild
    ? appsHostContractRebuildStepName
    : (removedNames.get(number) ?? `${number}_step`);
const applied = (steps: ReadonlyArray<{ readonly name: string }>, through: number) =>
  steps.slice(0, through + 1).map((step) => step.name);

tests(declarations, {
  "each-worker-applies-through-the-named-step": property(
    {
      listed: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 18 }))),
      named: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
    },
    ({ listed, named }) =>
      Effect.sync(() => {
        const numbers = [...new Set([1, contractRebuild, ...listed])]
          .filter((number) => !removed.includes(number))
          .toSorted((left, right) => left - right);
        const twin = numbers.map((number) => ({ name: nameOf(number) }));
        const front = twin.filter((step) => step.name !== appsHostContractRebuildStepName);
        const name = nameOf(named);
        const known = numbers.includes(named) || removed.includes(named);
        const expected = numbers.filter((number) => number <= named).map(nameOf);
        const twinThrough = appliedThrough(twin, name, true);
        const frontThrough = appliedThrough(front, name, false);
        if (!known) {
          expect([name, twinThrough, frontThrough]).toEqual([name, -1, -1]);
          return;
        }
        expect([name, applied(twin, twinThrough)]).toEqual([name, expected]);
        expect([name, applied(front, frontThrough)]).toEqual([
          name,
          expected.filter((step) => step !== appsHostContractRebuildStepName),
        ]);
      }),
    { runs: 80 },
  ),
});
