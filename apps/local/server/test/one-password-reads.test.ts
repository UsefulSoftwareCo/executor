import { expect } from "@effect/vitest";
import { property, standInOp, standInOpState, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  appPage,
  guardedOnAPage,
  keepsListingsOnAPage,
  readsAfterAnOlderRead,
  readsAfterARefusal,
  readsWhileAValueIsRefused,
  whereItsKeyIs,
} from "../testing/one-password-reads.ts";
import declarations from "./one-password-reads.verifies.ts";

const notebook = {
  connection: "account:USERACME00000000000000WORK",
  reference: "op://vaultwork00000000000000000/itemnotebook00000000000000/credential",
};

const notLookedUp = {
  problem: "Executor could not look up where this account's key is kept.",
  action:
    "Reload this page. If it stays like this, enter the credentials again under Update credentials.",
};
const working = { status: "ok", kind: null, message: null };
const notKnown = {
  status: "failed",
  kind: "unverified",
  message: `${notLookedUp.problem} ${notLookedUp.action}`,
};

tests(declarations, {
  "a-page-has-no-served-app-listed-again": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* keepsListingsOnAPage({ app: ["acc_typed"], user: ["acc_typed"] })).toBe(
          false,
        );
        expect(yield* keepsListingsOnAPage({ app: ["acc_pointer"], user: [] })).toBe(true);
        expect(yield* keepsListingsOnAPage({ app: [], user: ["acc_typed", "acc_pointer"] })).toBe(
          true,
        );
        expect(yield* keepsListingsOnAPage({ app: ["acc_unknown"], user: [] })).toBe(true);
      }),
    { runs: 1 },
  ),
  "a-page-knows-every-account-that-may-ask": property(
    {},
    () =>
      Effect.gen(function* () {
        const accounts = ["acc_typed", "acc_pointer", "acc_unknown", "acc_spoiled", "acc_locked"];
        expect(yield* guardedOnAPage(accounts)).toEqual({
          acc_pointer: { asks: true },
          acc_unknown: { asks: true, unread: notKnown.message },
          acc_spoiled: { asks: false, unread: notKnown.message },
          acc_locked: {
            asks: true,
            unread: "1Password is locked. Unlock 1Password, then try again.",
          },
        });
        expect(yield* whereItsKeyIs("acc_typed")).toEqual({});
        expect(yield* whereItsKeyIs("acc_pointer")).toEqual({ keptIn: "1Password" });
        expect(yield* whereItsKeyIs("acc_unknown")).toEqual({ keyProblem: notLookedUp });
        expect(yield* whereItsKeyIs("acc_spoiled")).toEqual({ keyProblem: notLookedUp });
      }),
    { runs: 1 },
  ),
  "an-app-page-checks-no-key-it-could-not-look-up": property(
    {},
    () =>
      Effect.gen(function* () {
        const page = yield* appPage(["acc_pointer", "acc_typed"], { failsOnceFor: "acc_pointer" });
        expect(page.checked).toEqual([]);
        expect(page.states).toEqual({ acc_pointer: notKnown, acc_typed: working });
        expect(page.later).toEqual({
          checked: [],
          states: { acc_pointer: working, acc_typed: working },
        });
        expect(page.asked).toEqual([["acc_pointer"], ["acc_typed"]]);
      }),
    { runs: 1 },
  ),
  "a-spoiled-key-stops-no-other-check": property(
    {},
    () =>
      Effect.gen(function* () {
        const page = yield* appPage(["acc_spoiled", "acc_typed"]);
        expect(page.checked).toEqual(["acc_typed"]);
        expect(page.states).toEqual({ acc_spoiled: notKnown, acc_typed: working });
        expect(page.asked).toEqual([["acc_spoiled"], ["acc_typed"]]);
      }),
    { runs: 1 },
  ),
  "an-app-page-without-1password-is-itself-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const accounts = ["acc_typed", "acc_typed_too"];
        const page = yield* appPage(accounts, { failsOnceFor: "acc_typed" });
        expect(page.checked).toEqual([]);
        expect(page.states).toEqual({ acc_typed: notKnown, acc_typed_too: working });
        expect(page.later).toEqual({
          checked: accounts,
          states: { acc_typed: working, acc_typed_too: working },
        });
      }),
    { runs: 1 },
  ),
  "a-refused-value-is-not-served-again": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp(standInOpState({ key: "earlier-key", other: "other-key" }));
        const answers = yield* readsAfterARefusal({
          ...notebook,
          opPath: op.path,
          decline: op.change((state) => ({ ...state, app: "declines" })),
        });
        expect(answers).toEqual({
          first: "earlier-key",
          refused: { failed: "declined" },
          next: { failed: "declined" },
        });
      }),
    { runs: 1 },
  ),
  "an-older-read-brings-no-refused-value-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp({
          ...standInOpState({ key: "earlier-key", other: "other-key" }),
          app: "asks",
        });
        const answers = yield* readsAfterAnOlderRead({
          ...notebook,
          opPath: op.path,
          asked: op.asked,
          approveOnlyTheOpenQuestion: op.change((state) => ({
            ...state,
            app: "approves-only-the-open-question",
          })),
          refused: "earlier-key",
        });
        expect(answers).toEqual({
          running: "earlier-key",
          refused: { failed: "declined" },
          next: { failed: "declined" },
        });
      }),
    { runs: 1 },
  ),
  "every-waiting-call-is-answered": property(
    {},
    () =>
      Effect.gen(function* () {
        const op = yield* standInOp({
          ...standInOpState({ key: "current-key", other: "other-key" }),
          app: "asks",
        });
        const answers = yield* readsWhileAValueIsRefused({
          opPath: op.path,
          asked: op.asked,
          approve: op.change((state) => ({ ...state, app: "unlocked" })),
          ...notebook,
          another: "op://vaultwork00000000000000000/itembank000000000000000000/password",
          refused: "earlier-key",
        });
        expect(answers).toEqual({
          running: "current-key",
          refused: "current-key",
          joined: "current-key",
          last: "other-key",
        });
      }),
    { runs: 1 },
  ),
});
