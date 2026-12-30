import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { twoFactorHost } from "../testing/two-factor.ts";
import declarations from "./two-factor.verifies.ts";

tests(declarations, {
  "a-code-follows-the-password": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* twoFactorHost;
        const { person: ana } = yield* host.register("ana", yield* host.invite("ana@example.com"));
        const plain = yield* host.signIn("ana");
        expect(yield* host.signedInAs(plain.person)).toBe("ana@example.com");

        const app = yield* host.turnOn(ana);
        expect(app.status).toBe(200);
        expect(yield* host.signedInAs(ana), "setting it up keeps the session").toBe(
          "ana@example.com",
        );

        const { person, answer } = yield* host.signIn("ana");
        expect(answer["twoFactorRedirect"]).toBe(true);
        expect(yield* host.signedInAs(person)).toBeNull();
        const wrong = yield* person("/two-factor/verify-totp", { code: "abcdef" });
        expect(wrong.status).toBe(401);
        expect(yield* host.signedInAs(person)).toBeNull();
        const right = yield* person("/two-factor/verify-totp", { code: yield* app.code });
        expect(right.status).toBe(200);
        expect(yield* host.signedInAs(person)).toBe("ana@example.com");

        const other = yield* host.signIn("owner");
        expect(yield* host.signedInAs(other.person)).toBe("owner@example.com");
      }),
    { runs: 1 },
  ),
  "a-backup-code-works-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* twoFactorHost;
        const { backupCodes } = yield* host.turnOn(host.owner);
        const [code] = backupCodes;

        const first = yield* host.signIn("owner");
        const used = yield* first.person("/two-factor/verify-backup-code", { code });
        expect(used.status).toBe(200);
        expect(yield* host.signedInAs(first.person)).toBe("owner@example.com");

        const second = yield* host.signIn("owner");
        const again = yield* second.person("/two-factor/verify-backup-code", { code });
        expect(again.status).toBe(401);
        expect(yield* host.signedInAs(second.person)).toBeNull();

        const off = yield* first.person("/two-factor/disable", { password: "password-123456" });
        expect(off.status).toBe(200);
        const after = yield* host.signIn("owner");
        expect(yield* host.signedInAs(after.person)).toBe("owner@example.com");
      }),
    { runs: 1 },
  ),
  "an-invitation-does-not-skip-the-code": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* twoFactorHost;
        const { person } = yield* host.register("ana", yield* host.invite("ana@example.com"));
        const app = yield* host.turnOn(person);
        yield* host.owner("/organization/remove-member", {
          memberIdOrEmail: "ana@example.com",
          organizationId: host.team,
        });

        const back = yield* host.register("ana", yield* host.invite("ana@example.com"));
        expect(back.status).toBe(200);
        expect(yield* host.memberships("ana")).toHaveLength(1);
        expect(yield* host.signedInAs(back.person)).toBeNull();

        const signingIn = yield* host.signIn("ana");
        yield* signingIn.person("/two-factor/verify-totp", { code: yield* app.code });
        expect(yield* host.signedInAs(signingIn.person)).toBe("ana@example.com");
      }),
    { runs: 1 },
  ),
});
