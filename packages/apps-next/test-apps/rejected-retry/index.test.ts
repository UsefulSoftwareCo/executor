import { expect, it } from "@effect/vitest";
import { Accounts, Provider } from "apps";
import { Effect, Exit, Redacted, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { HostCapabilities } from "../../src/contract.ts";
import { Host, HostInvocation } from "../../src/internal/host.ts";

const Service = Provider.apiKey({
  name: "Retry service",
  label: "Key",
  hosts: ["service.example"],
});
const accounts = Accounts.declare({ user: { service: Service } });
const several = Accounts.declare({ user: { services: Provider.many(Service) } });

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

const counting = () => {
  const counts = { tokens: 0, rejected: 0 };
  const capabilities = {
    accounts: {
      token: async () => {
        counts.tokens += 1;
        return {
          ok: true,
          value: {
            method: "key",
            label: "Work",
            token: `t${counts.tokens}`,
            fields: {},
            expiresAt: null,
            scopes: [],
          },
        };
      },
      owners: async () => ({ ok: true, value: [] }),
      list: async () => ({ ok: true, value: { accounts: [], url: null } }),
      rejected: async () => {
        counts.rejected += 1;
        return { ok: true, value: { renewed: true } };
      },
    },
  } as unknown as HostCapabilities;
  return { counts, capabilities };
};

const answering = (statuses: ReadonlyArray<number>) => {
  let seen = 0;
  return HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(null, { status: statuses[Math.min(seen++, statuses.length - 1)] ?? 200 }),
      ),
    ),
  );
};

const host = (capabilities: HostCapabilities) => ({
  capabilities,
  appId: "app_test",
  appUrl: "http://app.test",
});

it.effect("requests one invocation makes share the token it resolved", () => {
  const { counts, capabilities } = counting();
  return Effect.gen(function* () {
    const account = yield* accounts.user.service.of("u1");
    const call = (invocation: string) =>
      account.http
        .get("https://service.example/me")
        .pipe(Effect.provideService(HostInvocation, invocation));
    yield* call("invocation-1");
    yield* call("invocation-1");
    expect(counts.tokens).toBe(1);
    yield* call("invocation-2");
    expect(counts.tokens).toBe(2);
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, answering([200])),
    Effect.provideService(Host, host(capabilities)),
  );
});

it.effect("a service that refuses the token makes the retry resolve a fresh one", () => {
  const { counts, capabilities } = counting();
  return Effect.gen(function* () {
    const account = yield* accounts.user.service.of("u1");
    yield* account.http
      .get("https://service.example/me")
      .pipe(Effect.provideService(HostInvocation, "invocation-1"));
    expect(counts.tokens).toBe(2);
    expect(counts.rejected).toBe(1);
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, answering([401, 200])),
    Effect.provideService(Host, host(capabilities)),
  );
});

it.effect("reportRejected drops the token the invocation held", () => {
  const { counts, capabilities } = counting();
  return Effect.gen(function* () {
    const account = yield* accounts.user.service.of("u1");
    const call = () =>
      account.http
        .get("https://service.example/me")
        .pipe(Effect.provideService(HostInvocation, "invocation-1"));
    yield* call();
    yield* account.reportRejected(Redacted.make("t1"));
    yield* call();
    expect(counts.tokens).toBe(2);
    expect(counts.rejected).toBe(1);
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, answering([200])),
    Effect.provideService(Host, host(capabilities)),
  );
});

it.effect("a list or owners call told to try again carries the host's retryAfterMs", () =>
  Effect.gen(function* () {
    const later = async () => ({
      ok: false,
      error: { reason: "RetryLater", message: "Try again.", retryAfterMs: 5000 },
    });
    const host = {
      accounts: { ...capabilities(later as never).accounts, list: later, owners: later },
    } as unknown as HostCapabilities;
    const run = <A, E>(work: Effect.Effect<A, E, HttpClient.HttpClient>) =>
      Effect.flip(work).pipe(
        Effect.provideService(HttpClient.HttpClient, refusing),
        Effect.provideService(Host, {
          capabilities: host,
          appId: "app_test",
          appUrl: "http://app.test",
        }),
      );
    for (const error of [
      yield* run(several.user.services.of("u1")),
      yield* run(Stream.runCollect(several.user.services.all)),
      yield* run(Stream.runCollect(accounts.user.service.all)),
    ])
      expect(error).toMatchObject({ _tag: "AccountUnavailable", retryAfterMs: 5000 });
  }),
);
