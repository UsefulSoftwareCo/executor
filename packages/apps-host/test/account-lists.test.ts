import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  departed,
  listed,
  member,
  noneListed,
  unavailable,
  withAccountLists,
} from "../testing/account-lists.ts";
import declarations from "./account-lists.verifies.ts";

tests(declarations, {
  "reads-do-not-wait-for-the-link": property(
    {},
    () =>
      withAccountLists((lists) =>
        Effect.gen(function* () {
          expect(yield* lists.whileLinkIsHeld).toEqual({ membersRead: true, answer: listed });
        }),
      ),
    { runs: 1 },
  ),
  "a-failed-read-is-unavailable": property(
    {},
    () =>
      withAccountLists((lists) =>
        Effect.gen(function* () {
          for (const failing of [
            ["link"],
            ["accounts"],
            ["members"],
            ["link", "accounts"],
            ["link", "members"],
          ] as const)
            expect(yield* lists.whenAllFail(failing), failing.join(" and ")).toEqual(unavailable);
          expect(yield* lists.list(member)).toEqual(listed);
        }),
      ),
    { runs: 1 },
  ),
  "a-departed-member-has-none": property(
    {},
    () =>
      withAccountLists((lists) =>
        Effect.gen(function* () {
          expect(yield* lists.list(departed)).toEqual(noneListed);
          expect(yield* lists.list(member)).toEqual(listed);
        }),
      ),
    { runs: 1 },
  ),
});
