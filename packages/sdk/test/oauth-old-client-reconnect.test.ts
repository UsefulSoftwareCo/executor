import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  currentCallback,
  previousCallback,
  scopesSupported,
  withOAuthCallbackHost,
  type OAuthCallbackHost,
} from "../testing/oauth-callbacks.ts";
import declarations from "./oauth-old-client-reconnect.verifies.ts";

const entered = { clientId: "entered-by-hand", clientSecret: "entered-secret" };
const post: { readonly scopes: ReadonlyArray<string>; readonly authMethod: string } = {
  scopes: scopesSupported,
  authMethod: "client_secret_post",
};
const withNone = ["client_secret_post", "client_secret_basic", "none"];

const connected = (host: OAuthCallbackHost, input: Parameters<OAuthCallbackHost["signIn"]>[0]) =>
  host
    .signIn(input)
    .pipe(
      Effect.flatMap((result) =>
        result.kind === "completed"
          ? Effect.succeed(result)
          : Effect.die(new Error(`The service refused the sign-in: ${result.reason}`)),
      ),
    );

const registeredBefore = (host: OAuthCallbackHost, owner: string, key?: typeof post) =>
  Effect.gen(function* () {
    const first = yield* connected(host, { owner, redirectUri: previousCallback });
    const stored = yield* host.asMigrated({
      owner,
      account: first.account,
      ...(key === undefined ? {} : { key }),
    });
    return { ...first, stored };
  });

const enteredBefore = (
  host: OAuthCallbackHost,
  owner: string,
  key?: typeof post,
  client: { readonly clientId: string; readonly clientSecret?: string } = entered,
) =>
  Effect.gen(function* () {
    host.server.addClient(client.clientId, [previousCallback]);
    const first = yield* connected(host, { owner, redirectUri: previousCallback, client });
    const stored = yield* host.asMigrated({
      owner,
      account: first.account,
      ...(key === undefined ? {} : { key }),
    });
    return { ...first, stored };
  });

tests(declarations, {
  "registered-client-is-replaced": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const same = yield* registeredBefore(host, "organization:same", post);
          const drifted = yield* registeredBefore(host, "organization:drifted", post);
          const keyless = yield* registeredBefore(host, "organization:keyless");
          const reconnected = (owner: string, old: typeof same) =>
            Effect.gen(function* () {
              const again = yield* host.signIn({ owner, account: old.account });
              expect(again).toMatchObject({
                kind: "completed",
                account: old.account,
                redirect: currentCallback,
              });
              expect(again.kind === "completed" && again.client).not.toBe(old.client);
              expect((yield* host.storedClients(owner)).map((client) => client.id)).toContain(
                old.stored,
              );
            });
          yield* reconnected("organization:same", same);
          host.server.advertise({ authMethods: withNone, scopes: [...scopesSupported, "admin"] });
          yield* reconnected("organization:drifted", drifted);
          yield* reconnected("organization:keyless", keyless);
        }),
      ),
    { runs: 1 },
  ),
  "entered-client-is-kept": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const owner = "organization:entered";
          const first = yield* enteredBefore(host, owner, post);
          const kept = {
            kind: "completed",
            account: first.account,
            redirect: previousCallback,
            client: entered.clientId,
          };
          host.server.advertise({ authMethods: withNone, scopes: [...scopesSupported, "admin"] });
          expect(yield* host.signIn({ owner, account: first.account })).toEqual(kept);
          expect(yield* host.signIn({ owner, account: first.account })).toEqual(kept);
          expect(host.server.registrations()).toBe(1);

          const replaced = yield* registeredBefore(host, "organization:replaced", {
            ...post,
            scopes: ["elsewhere"],
          });
          const own = "entered-after";
          host.server.addClient(own, [currentCallback]);
          yield* host.executor.oauthClients.update({
            owner: "organization:replaced",
            client: replaced.stored,
            clientId: own,
          } as never);
          expect(
            yield* host.signIn({ owner: "organization:replaced", account: replaced.account }),
          ).toMatchObject({ kind: "completed", redirect: currentCallback, client: own });
        }),
      ),
    { runs: 1 },
  ),
  "current-clients-are-unchanged": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const registered = yield* connected(host, { owner: "organization:registered" });
          expect(
            yield* host.signIn({
              owner: "organization:registered",
              account: registered.account,
            }),
          ).toEqual(registered);

          host.server.addClient(entered.clientId, [currentCallback]);
          const manual = yield* connected(host, { owner: "organization:manual", client: entered });
          yield* host.rewriteGrant(manual.account, ({ redirectUri: _sent, ...kept }) => kept);
          const clients = host.server.registrations();
          host.server.advertise({ authMethods: withNone });
          expect(
            yield* host.signIn({ owner: "organization:manual", account: manual.account }),
          ).toEqual(manual);
          expect(host.server.registrations()).toBe(clients);
        }),
      ),
    { runs: 1 },
  ),
  "no-registration-keeps-the-client": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const owner = "organization:closed";
          const first = yield* registeredBefore(host, owner, post);
          host.server.advertise({ registers: false, authMethods: withNone });
          expect(yield* host.signIn({ owner, account: first.account })).toEqual({
            kind: "completed",
            account: first.account,
            redirect: previousCallback,
            client: first.client,
          });
        }),
      ),
    { runs: 1 },
  ),
  "unknown-callback-is-reported": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const reports = (owner: string, account: string) =>
            host
              .setup({ owner, account })
              .pipe(Effect.map((setup) => setup.callbackUnknown === true));
          const known = yield* enteredBefore(host, "organization:known", post);
          expect(yield* reports("organization:known", known.account)).toBe(false);
          const secret = yield* enteredBefore(host, "organization:unknown");
          expect(yield* reports("organization:unknown", secret.account)).toBe(true);
          expect(yield* reports("organization:known", secret.account)).toBe(false);
          const proven = yield* registeredBefore(host, "organization:proven");
          expect(yield* reports("organization:proven", proven.account)).toBe(false);
          const newer = yield* connected(host, { owner: "organization:newer" });
          expect(yield* reports("organization:newer", newer.account)).toBe(false);

          host.server.advertise({ authMethods: ["none"] });
          const secretless = yield* registeredBefore(host, "organization:public");
          expect(yield* reports("organization:public", secretless.account)).toBe(true);
          const before = host.server.registrations();
          expect(
            yield* host.signIn({ owner: "organization:public", account: secretless.account }),
          ).toMatchObject({ kind: "refused", redirect: currentCallback });
          expect(host.server.registrations()).toBe(before);
        }),
      ),
    { runs: 1 },
  ),
});
