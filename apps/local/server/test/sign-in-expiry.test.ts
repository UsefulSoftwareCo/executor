import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { localSignIn } from "../testing/local-sign-in.ts";
import declarations from "./sign-in-expiry.verifies.ts";

const signInExpired = `update session set "expiresAt" = now() - interval '20 minutes',
  "updatedAt" = now() - interval '7 days'`;
const signInCutShort = `update session set "expiresAt" = now() - interval '1 second',
  "updatedAt" = now() + interval '1 second'`;
const accessEnds = (when: string) => `update "oauthAccessToken" set "expiresAt" = ${when}`;

tests(declarations, {
  "access-keeps-its-hour": property(
    {},
    () =>
      localSignIn((local) =>
        Effect.gen(function* () {
          const { client, last, bound } = yield* local.running((app) =>
            Effect.gen(function* () {
              yield* app.save;
              const other = yield* app.connect;
              const bound = yield* app.renew(other.client, other.access, { scope: "mcp" });
              const { client, access: last } = yield* app.connect;
              expect(last.expires_in).toBe(3_600);
              expect(yield* app.reaches(last)).toBe("works");
              expect(yield* app.reaches(bound)).toBe("works");
              return { client, last, bound };
            }),
          );
          yield* local.stopped(signInExpired);
          const renewed = yield* local.running((app) =>
            Effect.gen(function* () {
              expect(yield* app.reaches(last), "after the sign-in expired").toBe("works");
              expect(yield* app.reaches(bound), "access that cannot be renewed").not.toBe("works");
              return yield* app.renew(client, last);
            }),
          );
          yield* local.stopped(signInCutShort);
          yield* local.running((app) =>
            Effect.gen(function* () {
              expect(yield* app.reaches(last), "a sign-in that was cut short").not.toBe("works");
              expect(yield* app.reaches(renewed), "renewed without a sign-in").toBe("works");
            }),
          );
          yield* local.stopped(signInExpired);
          yield* local.stopped(accessEnds("now() - interval '1 second'"));
          yield* local.running((app) =>
            Effect.gen(function* () {
              expect(yield* app.reaches(last), "after its own hour").not.toBe("works");
            }),
          );
          yield* local.stopped(accessEnds("now() + interval '30 minutes'"));
          yield* local.running((app) =>
            Effect.gen(function* () {
              expect(yield* app.reaches(last)).toBe("works");
              yield* app.revoke;
              expect(yield* app.reaches(last), "after its connection was revoked").not.toBe(
                "works",
              );
              expect(yield* app.reaches(renewed)).not.toBe("works");
            }),
          );
        }),
      ),
    { runs: 1 },
  ),
});
