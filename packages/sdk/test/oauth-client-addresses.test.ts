import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  currentCallback,
  elsewhere,
  previousCallback,
  scopesSupported,
  service,
  withOAuthCallbackHost,
  type OAuthCallbackHost,
} from "../testing/oauth-callbacks.ts";
import declarations from "./oauth-client-addresses.verifies.ts";

const owner = "organization:one";
const entered = { clientId: "entered-by-hand", clientSecret: "entered-secret" };
const named = (tokenUrl: string, more: Readonly<Record<string, unknown>> = {}) => ({
  authorizationUrl: `${service}/authorize`,
  tokenUrl,
  issuer: service,
  scopes: scopesSupported,
  tokenEndpointAuthMethod: "client_secret_post",
  ...more,
});
const atElsewhere = named(`${elsewhere}/token`);
const described = {
  discover: `${elsewhere}/mcp`,
  authorizationServerMetadataUrl: `${elsewhere}/metadata`,
};

const outcome = (
  host: OAuthCallbackHost,
  input: Partial<Parameters<OAuthCallbackHost["signIn"]>[0]> = {},
) =>
  host.signIn({ owner, ...input }).pipe(
    Effect.match({
      onSuccess: (result) =>
        result.kind === "completed" ? { client: result.client } : { refused: result.reason },
      onFailure: (error) => {
        const { _tag, reason } = error as { readonly _tag: string; readonly reason?: string };
        return { asks: _tag, ...(reason === undefined ? {} : { reason }) };
      },
    }),
  );
const explained = (
  host: OAuthCallbackHost,
  input: Partial<Parameters<OAuthCallbackHost["signIn"]>[0]>,
) =>
  host.signIn({ owner, ...input }).pipe(
    Effect.match({
      onSuccess: () => "signed in",
      onFailure: (error) => (error as { readonly message: string }).message,
    }),
  );
const account = (
  host: OAuthCallbackHost,
  input: Partial<Parameters<OAuthCallbackHost["signIn"]>[0]>,
) =>
  host
    .signIn({ owner, ...input })
    .pipe(
      Effect.flatMap((result) =>
        result.kind === "completed"
          ? Effect.succeed(result.account)
          : Effect.die(new Error(`The service refused the sign-in: ${result.reason}`)),
      ),
    );

tests(declarations, {
  "saved-client-stays-at-its-address": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          host.server.addClient(entered.clientId, [currentCallback]);
          yield* outcome(host, { client: entered });
          yield* outcome(host);
          yield* host.anotherPerson();
          host.server.describeElsewhere({
            token_endpoint: `${elsewhere}/token`,
            registration_endpoint: undefined,
          });
          const stored = yield* host.storedClients(owner);
          expect(stored).toHaveLength(2);
          for (const declares of [atElsewhere, described]) {
            expect(yield* outcome(host, { declares })).toEqual({ asks: "OAuthClientUnavailable" });
            for (const { id } of stored) {
              expect(yield* outcome(host, { declares, saved: id })).toEqual({
                asks: "OAuthClientNotFound",
              });
              const said = yield* explained(host, { declares, saved: id });
              expect(said).toContain(`registered for ${service},`);
              expect(said).toContain(`signs in at ${elsewhere}/token;`);
            }
          }
          expect(host.server.elsewhereRequests()).toEqual([]);
        }),
      ),
    { runs: 1 },
  ),
  "setup-names-the-service": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          host.server.addClient(entered.clientId, [currentCallback]);
          const other = yield* account(host, { declares: atElsewhere, client: entered });
          expect(yield* host.setup({ owner, account: other })).toMatchObject({
            issuer: `${elsewhere}/token`,
            namedIssuer: service,
          });
          const published = yield* account(host, {
            declares: named(`${service}/token`),
            client: entered,
          });
          const setup = yield* host.setup({ owner, account: published });
          expect(setup.issuer).toBe(service);
          expect(setup.namedIssuer).toBeUndefined();
          const itself = yield* account(host, {
            declares: named(`${elsewhere}/token`, { issuer: `${elsewhere}/token` }),
            client: entered,
          });
          const same = yield* host.setup({ owner, account: itself });
          expect(same.issuer).toBe(`${elsewhere}/token`);
          expect(same.namedIssuer).toBeUndefined();
          host.server.describeElsewhere({ registration_endpoint: `${elsewhere}/register` });
          const registers = yield* account(host, { declares: described, client: entered });
          const automatic = yield* host.setup({ owner, account: registers });
          expect(automatic).toMatchObject({ mode: "automatic", issuer: `${service}/token` });
          expect(automatic.namedIssuer).toBeUndefined();
        }),
      ),
    { runs: 1 },
  ),
  "client-for-that-address-signs-in": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          host.server.addClient(entered.clientId, [currentCallback]);
          const own = yield* account(host, { declares: atElsewhere, client: entered });
          expect(yield* outcome(host, { declares: atElsewhere, account: own })).toEqual({
            client: entered.clientId,
          });
          const [saved] = yield* host.storedClients(owner);
          expect(yield* outcome(host, { declares: atElsewhere, saved: saved?.id ?? "" })).toEqual({
            client: entered.clientId,
          });
          expect(host.server.elsewhereRequests()).toEqual(
            Array.from({ length: 3 }, () => ({ path: "/token", client: entered.clientId })),
          );
          expect(yield* outcome(host, { saved: saved?.id ?? "" })).toEqual({
            asks: "OAuthClientNotFound",
          });
        }),
      ),
    { runs: 1 },
  ),
  "published-address-keeps-the-client": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const first = yield* outcome(host);
          yield* host.anotherPerson();
          for (const declares of [named(`${service}/token`), described]) {
            expect(yield* outcome(host, { declares })).toEqual(first);
            yield* host.anotherPerson();
          }
        }),
      ),
    { runs: 1 },
  ),
  "registration-serves-its-connection": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          host.server.describeElsewhere({ registration_endpoint: `${elsewhere}/register` });
          const registered = yield* outcome(host, { declares: described });
          expect(registered).toEqual({ client: expect.stringContaining("elsewhere-client") });
          expect(yield* host.storedClients(owner)).toEqual([]);
          yield* host.anotherPerson();
          const other = yield* outcome(host);
          expect(other).toEqual({ client: expect.not.stringContaining("elsewhere-client") });
        }),
      ),
    { runs: 1 },
  ),
  "same-address-reconnects": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const at = `${elsewhere}/token`;
          const describe = (address: string, registers: boolean) =>
            host.server.describeElsewhere({
              token_endpoint: address,
              registration_endpoint: registers ? `${elsewhere}/register` : undefined,
            });
          host.server.addClient(entered.clientId, [currentCallback]);
          host.server.tokensLast(1);
          describe(at, false);
          const accounts: Array<string> = [];
          for (const [before, after] of [
            [at, `${service}/token`],
            [`${service}/token`, at],
          ] as const) {
            host.server.advertise({ token: before });
            const own = yield* account(host, { declares: described, client: entered });
            accounts.push(own);
            host.server.advertise({ token: after });
            expect(yield* host.run(own)).toMatchObject({ access_token: "elsewhere-access" });
            expect(yield* outcome(host, { declares: described, account: own })).toEqual({
              client: entered.clientId,
            });
            expect(yield* host.run(own)).toMatchObject({ access_token: "elsewhere-access" });

            const old = {
              clientId: `at-previous-callback-${accounts.length}`,
              clientSecret: "old-secret",
            };
            host.server.addClient(old.clientId, [previousCallback]);
            host.server.advertise({ token: before });
            const previous = yield* account(host, {
              declares: described,
              client: old,
              redirectUri: previousCallback,
            });
            host.server.advertise({ token: after });
            expect(yield* outcome(host, { declares: described, account: previous })).toEqual({
              client: old.clientId,
            });

            const edited = `edited-${accounts.length}`;
            host.server.addClient(edited, [currentCallback]);
            const saved = yield* host.storedClients(owner);
            const used = (yield* host.grant(own)).oauthClient;
            expect(saved.map(({ id }) => id)).toContain(used);
            yield* host.executor.oauthClients.update({
              owner,
              client: used,
              clientId: edited,
            } as never);
            for (const token of [before, after]) {
              host.server.advertise({ token });
              expect(yield* outcome(host, { declares: described, account: own })).toEqual({
                client: edited,
              });
            }
          }

          host.server.advertise({ token: `${service}/token` });
          describe(at, true);
          const registered = yield* host.signIn({ owner, declares: described });
          if (registered.kind !== "completed") return expect(registered.kind).toBe("completed");
          host.server.advertise({ token: at });
          describe(at, false);
          expect(
            yield* outcome(host, { declares: described, account: registered.account }),
          ).toEqual({ client: registered.client });

          const sent = host.server.elsewhereRequests().length;
          describe(`${elsewhere}/other/token`, false);
          for (const own of accounts)
            expect(yield* outcome(host, { declares: described, account: own })).toEqual({
              asks: "OAuthClientUnavailable",
            });
          expect(host.server.elsewhereRequests()).toHaveLength(sent);
        }),
      ),
    { runs: 1 },
  ),
  "unavailable-service-is-tried-again": property(
    {},
    () =>
      withOAuthCallbackHost((host) =>
        Effect.gen(function* () {
          const first = yield* outcome(host);
          yield* host.anotherPerson();
          for (const declares of [named(`${service}/token`), described]) {
            for (const unavailable of ["refuses", "unreachable"] as const) {
              host.server.advertise({ unavailable });
              expect(yield* outcome(host, { declares })).toEqual({
                asks: "OAuthSetupFailed",
                reason: "service_unavailable",
              });
            }
            host.server.advertise({ unavailable: undefined });
            expect(yield* outcome(host, { declares })).toEqual(first);
            yield* host.anotherPerson();
          }
        }),
      ),
    { runs: 1 },
  ),
});
