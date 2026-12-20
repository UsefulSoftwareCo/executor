import { expect, it } from "@effect/vitest";
import { Accounts, Provider } from "apps";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { AccountRef, HostCapabilities } from "../../src/contract.ts";
import { Host, HostInvocation } from "../../src/internal/host.ts";

const Service = Provider.apiKey({
  name: "Invocation service",
  label: "Key",
  hosts: ["service.example"],
  check: (account) =>
    Effect.map(account.accessToken, (token) => ({ externalId: Redacted.value(token) })),
});

const accounts = Accounts.declare({ user: { service: Service } });

Accounts.hooks(accounts, {
  onLink: (event) => Effect.asVoid(event.account.accessToken),
});

const seen: Array<{
  readonly caller: string | null;
  readonly invocation: string | null | undefined;
}> = [];

const capabilities = {
  accounts: {
    token: async (
      _account: AccountRef,
      use: { readonly caller: string | null; readonly invocation?: string | null | undefined },
    ) => {
      seen.push({ caller: use.caller, invocation: use.invocation });
      return {
        ok: true,
        value: {
          method: "key",
          label: "Work",
          token: "t1",
          fields: {},
          expiresAt: null,
          scopes: [],
        },
      };
    },
    owners: async () => ({ ok: true, value: [] }),
    list: async () => ({ ok: true, value: { accounts: [], url: null } }),
    rejected: async () => ({ ok: true, value: { renewed: false } }),
  },
} as unknown as HostCapabilities;

const service = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }))),
);

const hosted = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  effect.pipe(
    Effect.provideService(HttpClient.HttpClient, service),
    Effect.provideService(Host, { capabilities, appId: "app_test", appUrl: "http://app.test" }),
  );

const ref = { name: "service", owner: { kind: "user" as const, userId: "u1" }, accountId: "acc_1" };

it.effect("a check and a hook the host runs ask for tokens under the host's id for that call", () =>
  Effect.gen(function* () {
    seen.length = 0;
    yield* hosted(Accounts.runCheck(ref)).pipe(
      Effect.provideService(HostInvocation, "profile-call-1"),
    );
    yield* hosted(
      Accounts.runHooks({
        id: "evt_1",
        kind: "linked",
        cause: "link",
        invocation: "hook-call-1",
        account: { ...ref, label: "Work", externalId: null },
      }),
    ).pipe(Effect.provideService(HostInvocation, "hook-call-1"));
    yield* hosted(Accounts.runCheck(ref));
    expect(seen).toEqual([
      { caller: null, invocation: "profile-call-1" },
      { caller: null, invocation: "hook-call-1" },
      { caller: null, invocation: null },
    ]);
  }),
);
