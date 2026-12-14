import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Account } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { accountSignInWarning, type AccountSummary } from "@executor-js/ui/contracts/dashboard";
import declarations from "./account-sign-in-warning.verifies.ts";

const now = Date.parse("2026-12-14T12:00:00Z");
const account = Schema.decodeUnknownSync(Account)({
  id: "acc_linear",
  provider: "prv_linear",
  method: "oauth",
  label: "Linear",
  description: null,
  owner: "user_1",
  createdAt: new Date("2026-12-01T00:00:00Z"),
});
const withSignIn = (signIn: AccountSummary["signIn"]): AccountSummary =>
  signIn === undefined ? account : { ...account, signIn };

tests(declarations, {
  "sign-in-state-wins-over-checks": property(
    {},
    () =>
      Effect.sync(() => {
        expect(accountSignInWarning(withSignIn({ state: "reconnect" }), now)).toBe("reconnect");
        expect(
          accountSignInWarning(
            withSignIn({ state: "saved", reconnectAt: new Date(now - 60_000) }),
            now,
          ),
        ).toBe("reconnect");
        expect(accountSignInWarning(withSignIn({ state: "unavailable" }), now)).toBe("unavailable");
        expect(
          accountSignInWarning(
            withSignIn({ state: "saved", reconnectAt: new Date(now + 60_000) }),
            now,
          ),
        ).toBeUndefined();
        expect(
          accountSignInWarning(withSignIn({ state: "saved", reconnectAt: null }), now),
        ).toBeUndefined();
        expect(accountSignInWarning(withSignIn(undefined), now)).toBeUndefined();
      }),
    { runs: 1 },
  ),
});
