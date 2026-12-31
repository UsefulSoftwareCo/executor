import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { recordedAccounts } from "../testing/app-event-accounts.ts";
import declarations from "./app-event-accounts.verifies.ts";

const naming = (id: string, member: string | undefined, account: string | null) => ({
  id,
  member,
  accounts: account === null ? [] : [account],
  account,
});

tests(declarations, {
  "names-the-account-the-app-named": property(
    {},
    () =>
      Effect.gen(function* () {
        const { recorded, refused } = yield* recordedAccounts([
          { member: "ada", account: "acc_work" },
          { member: "ada", account: "acc_home" },
          { member: "ada", account: null },
          { member: "ada" },
          { member: null, account: null },
          { member: null, account: "acc_work" },
          { member: "ada", account: "12345" },
          { member: "ada", account: `acc_${"x".repeat(252)}` },
          { member: "ada", account: "acc_a\u0000b" },
        ]);
        expect(refused).toEqual([6, 7, 8, 9]);
        expect(recorded).toHaveLength(5);
        expect(recorded).toEqual(
          expect.arrayContaining([
            naming("note-1", "ada", "acc_work"),
            naming("note-2", "ada", "acc_home"),
            naming("note-3", "ada", null),
            naming("note-4", "ada", null),
            naming("note-5", undefined, null),
          ]),
        );
      }),
    { runs: 1 },
  ),
});
