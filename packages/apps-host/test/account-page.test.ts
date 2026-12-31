import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { checksOnAPage } from "../testing/account-page.ts";
import declarations from "./account-page.verifies.ts";

const accounts = ["acc_other", "acc_typed"];
const guarding = (guarded: { readonly asks: boolean; readonly unread?: string }) => () =>
  Effect.succeed(new Map([["acc_other", guarded]]));
const unread = "The keys are locked. Unlock them, then try again.";
const working = { status: "ok", kind: null, message: null };

tests(declarations, {
  "a-page-leaves-an-app-with-a-guarded-key": property(
    {},
    () =>
      Effect.gen(function* () {
        expect((yield* checksOnAPage(accounts)).checked).toEqual(accounts);
        const guarded = yield* checksOnAPage(accounts, guarding({ asks: true }));
        expect(guarded.checked).toEqual([]);
        expect(guarded.asked).toEqual([["acc_other"], ["acc_typed"]]);
      }),
    { runs: 1 },
  ),
  "a-page-leaves-only-a-key-that-cannot-ask": property(
    {},
    () =>
      Effect.gen(function* () {
        const guarded = yield* checksOnAPage(accounts, guarding({ asks: false, unread }));
        expect(guarded.checked).toEqual(["acc_typed"]);
        expect(guarded.asked).toEqual([["acc_other"], ["acc_typed"]]);
      }),
    { runs: 1 },
  ),
  "a-page-says-why-a-guarded-key-was-not-read": property(
    {},
    () =>
      Effect.gen(function* () {
        expect((yield* checksOnAPage(accounts, guarding({ asks: true }))).states).toEqual({
          acc_other: working,
          acc_typed: working,
        });
        expect((yield* checksOnAPage(accounts, guarding({ asks: true, unread }))).states).toEqual({
          acc_other: { status: "failed", kind: "unverified", message: unread },
          acc_typed: working,
        });
      }),
    { runs: 1 },
  ),
});
