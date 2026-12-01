import { expect, it } from "@effect/vitest";
import { Accounts, Provider } from "apps";
import { Effect, Exit, Redacted } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HostCapabilities } from "../../src/contract.ts";
import { Host } from "../../src/internal/host.ts";

const Service = Provider.apiKey({
  name: "Retry service",
  label: "Key",
  hosts: ["service.example"],
});
const accounts = Accounts.declare({ user: { service: Service } });

const capabilities = (rejected: HostCapabilities["accounts"]["rejected"]) =>
  ({
    accounts: {
      token: async () => ({
        ok: true,
        value: {
          method: "key",
          label: "Work",
          token: "t1",
          fields: {},
          expiresAt: null,
          scopes: [],
        },
      }),
      owners: async () => ({ ok: true, value: [] }),
      list: async () => ({ ok: true, value: { accounts: [], url: null } }),
      rejected,
    },
  }) as unknown as HostCapabilities;

const refusing = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))),
);

const calling = (rejected: HostCapabilities["accounts"]["rejected"]) =>
  Effect.gen(function* () {
    const account = yield* accounts.user.service.of("u1");
    return yield* account.http.get("https://service.example/me");
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, refusing),
    Effect.provideService(Host, {
      capabilities: capabilities(rejected),
      appId: "app_test",
      appUrl: "http://app.test",
    }),
  );

it.effect(
  "a token the service refuses while Executor is already renewing it fails as AccountUnavailable with the host's retryAfterMs",
  () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        calling(async () => ({
          ok: false,
          error: {
            reason: "RetryLater",
            message: "service's token is being renewed.",
            retryAfterMs: 2500,
          },
        })),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      const error = Exit.isFailure(exit) ? exit.cause : undefined;
      expect(JSON.stringify(error)).toContain('"retryAfterMs":2500');
      expect(JSON.stringify(error)).toContain('"_tag":"AccountUnavailable"');
    }),
);

it.effect("a refusal with no retry time keeps the failure as it was", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      calling(async () => ({
        ok: false,
        error: { reason: "Unavailable", message: "The host could not answer." },
      })),
    );
    expect(JSON.stringify(Exit.isFailure(exit) ? exit.cause : undefined)).not.toContain(
      "retryAfterMs",
    );
  }),
);

it.effect("reportRejected carries retryAfterMs too", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      Effect.gen(function* () {
        const account = yield* accounts.user.service.of("u1");
        yield* account.reportRejected(Redacted.make("t1"));
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, refusing),
        Effect.provideService(Host, {
          capabilities: capabilities(async () => ({
            ok: false,
            error: { reason: "RetryLater", message: "renewing", retryAfterMs: 900 },
          })),
          appId: "app_test",
          appUrl: "http://app.test",
        }),
      ),
    );
    expect(JSON.stringify(Exit.isFailure(exit) ? exit.cause : undefined)).toContain(
      '"retryAfterMs":900',
    );
  }),
);
