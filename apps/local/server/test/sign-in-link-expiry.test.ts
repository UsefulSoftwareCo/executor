import { expect } from "@effect/vitest";
import { localHost, settled, tests } from "@executor-js/lab";
import { LocalAuthApi, PairingRejected } from "@executor-js/local-server/auth";
import { Effect, Redacted, Schema } from "effect";
import declarations from "./sign-in-link-expiry.verifies.ts";

const tokenOf = (link: { readonly url: Redacted.Redacted<string> }) =>
  Redacted.make(new URL(Redacted.value(link.url)).hash.replace("#pair=", ""));

tests(declarations, {
  "accepted-until-last-millisecond": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const administrator = yield* host.api(LocalAuthApi);
      const browser = yield* host.api(LocalAuthApi, { credential: "none" });
      const token = tokenOf(yield* administrator.auth.pair());
      yield* host.clock.advance("299999 millis");
      expect(yield* settled(browser.auth.exchange({ payload: { token } }))).toEqual({
        authenticated: true,
      });
    }),
  "rejected-after-five-minutes": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const administrator = yield* host.api(LocalAuthApi);
      const browser = yield* host.api(LocalAuthApi, { credential: "none" });
      const token = tokenOf(yield* administrator.auth.pair());
      yield* host.clock.advance("5 minutes");
      const answer = yield* settled(browser.auth.exchange({ payload: { token } }));
      expect(Schema.is(PairingRejected)(answer)).toBe(true);
      expect(yield* browser.auth.session()).toEqual({ authenticated: false });
    }),
});
