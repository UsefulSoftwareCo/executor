/**
 * Not one of the example apps: the platform's own check that `apps/testing`'s `link` answers a
 * provider's check as Executor does at link time.
 */
import { Accounts, Provider } from "apps";
import { Effect, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const Service = Provider.apiKey({
  name: "Checked service",
  label: "API key",
  hosts: ["api.checked.example"],
  check: (account) =>
    Effect.flatMap(account.accessToken, (token) => {
      const value = Redacted.value(token);
      return value.startsWith("bad")
        ? Provider.fail("unauthorized", "The service says this key is revoked.")
        : value.startsWith("limited")
          ? Provider.fail("rate_limited", "Try again in a minute.")
          : Effect.succeed({ externalId: `ext-${value}` });
    }),
});

export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

export const linkedIds: Array<string> = [];

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => Effect.sync(() => void linkedIds.push(event.account.externalId ?? "none")),
});

export const app = HttpRouter.add("GET", "/", Effect.succeed(HttpServerResponse.text("ok")));
