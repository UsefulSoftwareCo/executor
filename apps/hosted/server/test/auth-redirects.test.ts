import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { origin, startAuthHost } from "../testing/auth-host.ts";
import declarations from "./auth-redirects.verifies.ts";

const text = Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u));

tests(declarations, {
  "stay-on-trusted-origins": property(
    { page: text, name: text },
    ({ page, name }) =>
      Effect.gen(function* () {
        const visitor = (yield* startAuthHost("off")).browser();
        const visit = (target: string) =>
          Effect.promise(() =>
            visitor.send(
              "GET",
              `/verify-email?${new URLSearchParams({ token: "invalid", callbackURL: target })}`,
            ),
          );

        for (const target of [`/${page}`, `/${page}?next=%2F${name}`, `${origin}/${page}`]) {
          const response = yield* visit(target);
          expect(response.status, target).toBe(302);
          const location = new URL(response.headers.get("location") ?? "", origin);
          expect(location.origin, target).toBe(origin);
          expect(location.pathname, target).toBe(`/${page}`);
        }

        const elsewhere = `//${name}.example/${page}`;
        for (const target of [
          elsewhere,
          `https:${elsewhere}`,
          `/.${elsewhere}`,
          `/${page}/..${elsewhere}`,
          `/\t${elsewhere.slice(1)}`,
          `/${elsewhere.slice(1).replace("/", "\\")}`,
        ]) {
          const response = yield* visit(target);
          expect(response.status, target).toBe(403);
          expect(response.headers.get("location"), target).toBeNull();
          for (const field of ["callbackURL", "errorCallbackURL", "newUserCallbackURL"]) {
            const started = yield* Effect.promise(() =>
              visitor.send("POST", "/sign-in/social", { provider: "google", [field]: target }),
            );
            expect(started.status, `${field} ${target}`).toBe(403);
          }
        }
      }),
    { runs: 5 },
  ),
});
