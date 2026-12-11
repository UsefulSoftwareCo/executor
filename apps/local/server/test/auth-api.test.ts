import { expect } from "@effect/vitest";
import { localHost, settled, tests } from "@executor-js/lab";
import {
  AuthForbidden,
  LocalAuthApi,
  PairingRejected,
  PairingUnauthorized,
} from "@executor-js/local-server/auth";
import { Effect, Redacted, Schema } from "effect";
import declarations from "./auth-api.verifies.ts";

const foreignOrigin = "https://elsewhere.example";

const tokenOf = (link: { readonly url: Redacted.Redacted<string> }) =>
  Redacted.make(new URL(Redacted.value(link.url)).hash.replace("#pair=", ""));

const pairedBrowser = Effect.gen(function* () {
  const host = yield* localHost;
  const administrator = yield* host.api(LocalAuthApi);
  const browser = yield* host.api(LocalAuthApi, { credential: "none" });
  return { host, administrator, browser };
});

tests(declarations, {
  "pair-issues-link": () =>
    Effect.gen(function* () {
      const { host, administrator } = yield* pairedBrowser;
      const link = yield* administrator.auth.pair();
      expect(host.normaliser.value({ ...link, url: Redacted.value(link.url) }))
        .toMatchInlineSnapshot(`
        {
          "expiresAt": "<t:+5m>",
          "url": "http://<loopback>/#pair=<id:1>",
        }
      `);
    }),
  "pair-needs-key": () =>
    Effect.gen(function* () {
      const { browser } = yield* pairedBrowser;
      expect(Schema.is(PairingUnauthorized)(yield* settled(browser.auth.pair()))).toBe(true);
    }),
  "pair-unpaired-browser-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const sameOriginBrowser = yield* host.api(LocalAuthApi, {
        credential: "none",
        origin: host.baseUrl,
      });
      expect(Schema.is(AuthForbidden)(yield* settled(sameOriginBrowser.auth.pair()))).toBe(true);
    }),
  "pair-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const foreign = yield* host.api(LocalAuthApi, { origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.pair()))).toBe(true);
    }),
  "exchange-once": () =>
    Effect.gen(function* () {
      const { administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      expect(yield* browser.auth.session()).toEqual({ authenticated: false });
      expect(yield* settled(browser.auth.exchange({ payload: { token } }))).toEqual({
        authenticated: true,
      });
      expect(yield* browser.auth.session()).toEqual({ authenticated: true });
      const reused = yield* settled(browser.auth.exchange({ payload: { token } }));
      expect(Schema.is(PairingRejected)(reused)).toBe(true);
    }),
  "exchange-unknown-token-rejected": () =>
    Effect.gen(function* () {
      const { browser } = yield* pairedBrowser;
      const answer = yield* settled(
        browser.auth.exchange({ payload: { token: Redacted.make("a".repeat(64)) } }),
      );
      expect(Schema.is(PairingRejected)(answer)).toBe(true);
    }),
  "exchange-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const { host, administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      const answer = yield* settled(foreign.auth.exchange({ payload: { token } }));
      expect(Schema.is(AuthForbidden)(answer)).toBe(true);
      expect(yield* settled(browser.auth.exchange({ payload: { token } }))).toEqual({
        authenticated: true,
      });
    }),
  "session-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.session()))).toBe(true);
    }),
  "logout-ends-session": () =>
    Effect.gen(function* () {
      const { administrator, browser } = yield* pairedBrowser;
      const token = tokenOf(yield* administrator.auth.pair());
      yield* browser.auth.exchange({ payload: { token } });
      expect(yield* browser.auth.logout()).toEqual({ authenticated: false });
      expect(yield* browser.auth.session()).toEqual({ authenticated: false });
    }),
  "logout-foreign-origin-forbidden": () =>
    Effect.gen(function* () {
      const { host, administrator, browser } = yield* pairedBrowser;
      yield* browser.auth.exchange({
        payload: { token: tokenOf(yield* administrator.auth.pair()) },
      });
      const foreign = yield* host.api(LocalAuthApi, { credential: "none", origin: foreignOrigin });
      expect(Schema.is(AuthForbidden)(yield* settled(foreign.auth.logout()))).toBe(true);
      expect(yield* browser.auth.session()).toEqual({ authenticated: true });
    }),
});
