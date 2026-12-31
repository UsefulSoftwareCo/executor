import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AccountId, AccountCheckStatus, AppId, OwnerId, ProviderId } from "@executor-js/sdk";
import { Effect, Schema } from "effect";
import {
  accountAppStatus,
  accountSignInWarning,
  checkedWhenShown,
  keyReadWithoutAsking,
  type AccountSummary,
} from "@executor-js/ui/contracts/dashboard";
import declarations from "./account-app-status.verifies.ts";

const app = AppId.make("app_used");
const other = AppId.make("app_other");
const now = Date.parse("2026-06-01T00:00:00.000Z");
const checkedAt = new Date(now - 60_000);
const account = {
  id: AccountId.make("acc_checked"),
  provider: ProviderId.make("prv_service"),
  method: "oauth",
  label: "Service",
  description: null,
  owner: OwnerId.make("owner"),
  createdAt: checkedAt,
};

const signIns = [
  [undefined, undefined],
  [{ state: "saved", reconnectAt: null }, undefined],
  [{ state: "saved", reconnectAt: new Date(now + 1) }, undefined],
  [{ state: "saved", reconnectAt: new Date(now) }, "reconnect"],
  [{ state: "saved", reconnectAt: new Date(now - 1) }, "reconnect"],
  [{ state: "reconnect" }, "reconnect"],
  [{ state: "unavailable" }, "unavailable"],
] as const;

const Check = Schema.Struct({
  checkable: Schema.Boolean,
  check: Schema.NullOr(Schema.Struct({ status: AccountCheckStatus, current: Schema.Boolean })),
});
const entry = (id: AppId, input: typeof Check.Type) => ({
  app: id,
  checkable: input.checkable,
  check: input.check === null ? null : { ...input.check, checkedAt },
});
const working = { checkable: true, check: { status: "healthy", current: true } } as const;

tests(declarations, {
  "sign-in-wins-over-checks": property(
    { used: Schema.NullOr(Check), unrelated: Schema.NullOr(Check) },
    ({ used, unrelated }) =>
      Effect.sync(() => {
        const health = {
          account: account.id,
          info: null,
          infoCheckedAt: null,
          apps: [
            ...(unrelated === null ? [] : [entry(other, unrelated)]),
            ...(used === null ? [] : [entry(app, used)]),
          ],
        };
        for (const [signIn, warning] of signIns) {
          const summary: AccountSummary = {
            ...account,
            ...(signIn === undefined ? {} : { signIn }),
            health,
          };
          expect(accountSignInWarning(summary, now)).toBe(warning);
          const status = accountAppStatus(summary, app, now);
          if (warning !== undefined) expect(status).toEqual({ kind: "sign-in", state: warning });
          else if (used?.checkable)
            expect(status).toEqual({ kind: "check", health: entry(app, used) });
          else expect(status).toEqual({ kind: "unchecked" });
        }
      }),
    {
      runs: 300,
      regressions: {
        "expiry after a current Working check": { used: working, unrelated: null },
        "only the other app has a Working check": { used: null, unrelated: working },
      },
    },
  ),
  "an-unread-key-wins-over-checks": property({ used: Schema.NullOr(Check) }, ({ used }) =>
    Effect.sync(() => {
      const health = {
        account: account.id,
        info: null,
        infoCheckedAt: null,
        apps: used === null ? [] : [entry(app, used)],
      };
      const keyProblem = { problem: "The store is locked.", action: "Unlock it." };
      const summary: AccountSummary = { ...account, health, keptIn: "A store", keyProblem };
      expect(accountAppStatus(summary, app, now)).toEqual({ kind: "key", ...keyProblem });
      expect(checkedWhenShown(summary)).toBe(false);
      expect(checkedWhenShown({ ...account, health, keptIn: "A store" })).toBe(false);
      expect(checkedWhenShown({ ...account, health })).toBe(true);
    }),
  ),
  "an-unread-key-wins-over-unavailable": property({}, () =>
    Effect.sync(() => {
      const keyProblem = { problem: "The key's place is not known.", action: "Reload." };
      const unavailable = { state: "unavailable" } as const;
      const reconnect = { state: "reconnect" } as const;
      expect(accountAppStatus({ ...account, signIn: unavailable, keyProblem }, app, now)).toEqual({
        kind: "key",
        ...keyProblem,
      });
      expect(accountAppStatus({ ...account, signIn: unavailable }, app, now)).toEqual({
        kind: "sign-in",
        state: "unavailable",
      });
      expect(accountAppStatus({ ...account, signIn: reconnect, keyProblem }, app, now)).toEqual({
        kind: "sign-in",
        state: "reconnect",
      });
    }),
  ),
  "a-key-that-was-not-looked-up-is-not-checked": property(
    { used: Schema.NullOr(Check) },
    ({ used }) =>
      Effect.sync(() => {
        const health = {
          account: account.id,
          info: null,
          infoCheckedAt: null,
          apps: used === null ? [] : [entry(app, used)],
        };
        const keyProblem = { problem: "The key's place is not known.", action: "Reload." };
        const summary: AccountSummary = { ...account, health, keyProblem };
        expect(accountAppStatus(summary, app, now)).toEqual({ kind: "key", ...keyProblem });
        expect(checkedWhenShown(summary)).toBe(false);
        expect(keyReadWithoutAsking(summary)).toBe(false);
        expect(keyReadWithoutAsking({ ...account, health })).toBe(true);
      }),
  ),
});
