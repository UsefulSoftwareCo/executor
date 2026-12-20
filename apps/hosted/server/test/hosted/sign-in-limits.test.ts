import { expect } from "@effect/vitest";
import { hostedSignIns, newClientAddress, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./sign-in-limits.verifies.ts";

const people = 6;

tests(declarations, {
  "people-are-limited-apart": () =>
    Effect.gen(function* () {
      const host = yield* hostedSignIns;
      const addresses = Array.from({ length: people }, () => newClientAddress(host.product));
      const outcomes = yield* Effect.forEach(
        addresses,
        (from) =>
          host.signIn(from).pipe(
            Effect.as("signed in"),
            Effect.catchTag("HostedSignInFailed", (refused) =>
              Effect.succeed(`refused with ${refused.status} at ${refused.step}`),
            ),
          ),
        { concurrency: "unbounded" },
      );
      expect(outcomes).toEqual(addresses.map(() => "signed in"));
      const one = newClientAddress(host.product);
      const answers = yield* Effect.forEach(
        [1, 2, 3, 4],
        () =>
          host.status(one, "/api/auth/request-password-reset", {
            email: "nobody@example.com",
            redirectTo: "/",
          }),
        { concurrency: "unbounded" },
      );
      expect(answers.filter((status) => status === 429)).toHaveLength(1);
    }),
});
