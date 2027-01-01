import { expect, it } from "@effect/vitest";
import { Accounts, Provider } from "apps";
import { Effect, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { AccountRef, HostCapabilities } from "../../src/contract.ts";
import { accountIdOf } from "../../src/internal/events.ts";
import { Host } from "../../src/internal/host.ts";

const Desk = Provider.apiKey({ name: "Desk", label: "Key", hosts: ["desk.example"] });
const accounts = Accounts.declare({ user: { desk: Desk } });

/** A host whose member replaces the account linked to the slot. */
const host = () => {
  const now = { linked: "acc_work" };
  const capabilities = {
    accounts: {
      token: async ({ accountId }: AccountRef) =>
        accountId === undefined || accountId === now.linked
          ? {
              ok: true,
              value: {
                method: "key",
                label: now.linked,
                token: `key-${now.linked}`,
                fields: {},
                expiresAt: null,
                scopes: [],
                accountId: now.linked,
              },
            }
          : { ok: false, error: { reason: "NotLinked", message: "It is no longer linked." } },
      owners: async () => ({
        ok: true,
        value: [
          { owner: { kind: "user", userId: "u1" }, label: now.linked, accountId: now.linked },
        ],
      }),
    },
  } as unknown as HostCapabilities;
  const run = <A, E>(work: Effect.Effect<A, E, HttpClient.HttpClient>) =>
    work.pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null))),
        ),
      ),
      Effect.provideService(Host, {
        capabilities,
        appId: "app_test",
        appUrl: "http://app.test",
      }),
    );
  return { now, run };
};

it.effect("an account object names the account it read with after the member replaced it", () => {
  const { now, run } = host();
  return run(
    Effect.gen(function* () {
      const account = yield* accounts.user.desk.of("u1");
      yield* account.credential;
      now.linked = "acc_home";
      expect(yield* accountIdOf("note.added", account)).toBe("acc_work");
      expect(yield* accountIdOf("note.added", yield* accounts.user.desk.of("u1"))).toBe("acc_home");
    }),
  );
});

it.effect("an account object that read with two accounts names neither", () => {
  const { now, run } = host();
  return run(
    Effect.gen(function* () {
      const account = yield* accounts.user.desk.of("u1");
      yield* account.credential;
      now.linked = "acc_home";
      yield* account.credential;
      const refused = yield* Effect.flip(accountIdOf("note.added", account));
      expect(refused.message).toContain("was replaced while the app used it");
    }),
  );
});

it.effect("an account listed with its id never reads with the one that replaced it", () => {
  const { now, run } = host();
  return run(
    Effect.gen(function* () {
      const [account] = yield* Stream.runCollect(accounts.user.desk.all);
      if (account === undefined) return yield* Effect.die("No account was listed");
      now.linked = "acc_home";
      expect(yield* Effect.flip(account.credential)).toMatchObject({ _tag: "NotLinked" });
      expect(yield* accountIdOf("note.added", account)).toBe("acc_work");
    }),
  );
});

it.effect("a copy of an account object names what the object read with", () => {
  const { now, run } = host();
  return run(
    Effect.gen(function* () {
      const account = yield* accounts.user.desk.of("u1");
      yield* account.credential;
      now.linked = "acc_home";
      const copy = { ...account, label: "Mine" };
      expect(yield* accountIdOf("note.added", copy)).toBe("acc_work");
      const unread = { ...(yield* accounts.user.desk.of("u1")), label: "Mine" };
      expect(yield* accountIdOf("note.added", unread)).toBe("acc_home");
      const renamed = { ...account, id: "acc_earlier" };
      const refused = yield* Effect.flip(accountIdOf("note.added", renamed));
      expect(refused.message).toContain("was replaced while the app used it");
    }),
  );
});
