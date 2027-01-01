import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { FirstPartyOAuthClient } from "../src/contracts/oauth.ts";
import {
  clientDocument,
  currentCallback,
  elsewhere,
  scopesSupported,
  service,
  withOAuthCallbackHost,
  type OAuthCallbackHost,
} from "../testing/oauth-callbacks.ts";
import declarations from "./oauth-operator-client-hosts.verifies.ts";

const operator = Schema.decodeUnknownSync(FirstPartyOAuthClient)({
  id: "service",
  label: "Operator for Service",
  server: { authorizationUrl: `${service}/authorize`, tokenUrl: `${service}/token` },
  clientId: "operator-client",
  tokenEndpointAuthMethod: "none",
  defaultScopes: scopesSupported,
  placement: { hosts: ["*.api.service.test"] },
});

const elsewhereServer = Schema.decodeUnknownSync(FirstPartyOAuthClient.fields.server)({
  authorizationUrl: `${service}/authorize`,
  tokenUrl: `${elsewhere}/token`,
});

const owner = "organization:one";

const withHosts = <A, E>(
  hosts: ReadonlyArray<string> | undefined,
  use: (host: OAuthCallbackHost) => Effect.Effect<A, E>,
  client: FirstPartyOAuthClient = operator,
) =>
  withOAuthCallbackHost(
    (host) =>
      Effect.suspend(() => {
        host.server.addClient(operator.clientId, [currentCallback]);
        return use(host);
      }),
    { hosts, firstPartyClients: [client] },
  );

const unreached = ["mcp.elsewhere.test", "api.service.test", "*.eu.api.service.test"];

const signedIn = (
  host: OAuthCallbackHost,
  input: Partial<Parameters<OAuthCallbackHost["signIn"]>[0]> = {},
) =>
  host
    .signIn({ owner, ...input })
    .pipe(
      Effect.flatMap((result) =>
        result.kind === "completed"
          ? Effect.succeed(result)
          : Effect.die(new Error(`The service refused the sign-in: ${result.reason}`)),
      ),
    );

const outcome = (
  host: OAuthCallbackHost,
  account?: string,
  declares?: Readonly<Record<string, unknown>>,
) =>
  signedIn(host, {
    ...(account === undefined ? {} : { account }),
    ...(declares === undefined ? {} : { declares }),
  }).pipe(
    Effect.match({
      onSuccess: ({ client }) => ({ client }),
      onFailure: (error) => ({ asks: (error as { readonly _tag: string })._tag }),
    }),
  );

const reconnects = (host: OAuthCallbackHost, account: string, client: string) =>
  Effect.gen(function* () {
    const setup = yield* host.setup({ owner, account });
    const { ownClient } = setup as {
      readonly ownClient?: { readonly current?: true; readonly scopes: unknown };
    };
    const shown = ownClient?.current === true ? ownClient.scopes : setup.scopes;
    expect(yield* outcome(host, account)).toEqual({ client });
    expect(shown).toEqual(host.server.askedScopes());
    return setup;
  });

const forgetHosts = (host: OAuthCallbackHost, account: string) =>
  host.sql`update executor_accounts set allowed_hosts = null where id = ${account}`;

const operatorGrant = { firstParty: operator.id };
const asOperators = ({ fields, response, generation }: Record<string, unknown>) => ({
  ...operatorGrant,
  grant: "authorization_code",
  fields,
  response,
  generation: generation ?? 0,
});

const refusedForADay = (host: OAuthCallbackHost, account: string) =>
  Effect.gen(function* () {
    const day = 24 * 3600 * 1000;
    const now = yield* Clock.currentTimeMillis;
    yield* host.rewriteGrant(account, (grant) => ({
      ...grant,
      refusals: {
        reason: "client_rejected",
        since: now - 2 * day,
        counted: now,
        attempts: 48,
        triedAt: now,
      },
    }));
  });

tests(declarations, {
  "unreachable-app-asks-for-a-client": property(
    { registers: Schema.Boolean },
    ({ registers }) =>
      withHosts(unreached, (host) =>
        Effect.gen(function* () {
          host.server.advertise({ registers });
          expect(yield* outcome(host)).toEqual({ asks: "OAuthClientUnavailable" });

          const own = { clientId: "own-client", clientSecret: "own-secret" };
          host.server.addClient(own.clientId, [currentCallback]);
          const { account } = yield* signedIn(host, { client: own });
          expect(yield* outcome(host, account)).toEqual({ client: own.clientId });

          yield* host.rewriteGrant(account, asOperators);
          expect(yield* outcome(host, account)).toEqual({ asks: "OAuthClientUnavailable" });
        }),
      ),
    {
      runs: 1,
      regressions: { registers: { registers: true }, "registers none": { registers: false } },
    },
  ),
  "unreachable-app-registers-none": property(
    {},
    () =>
      withHosts(unreached, (host) =>
        Effect.gen(function* () {
          const before = host.server.registrations();
          yield* outcome(host);
          expect(host.server.registrations()).toBe(before);
          expect(yield* host.storedClients(owner)).toEqual([]);
        }),
      ),
    { runs: 1 },
  ),
  "other-scopes-register-as-before": property(
    {},
    () =>
      withHosts(unreached, (host) =>
        Effect.gen(function* () {
          host.server.advertise({ scopes: ["admin"] });
          const signIn = yield* outcome(host);
          expect(signIn).not.toHaveProperty("asks");
          expect(signIn).not.toEqual({ client: operator.clientId });
        }),
      ),
    { runs: 1 },
  ),
  "refused-client-is-not-kept": property(
    {},
    () =>
      withHosts(unreached, (host) =>
        Effect.gen(function* () {
          const old = { clientId: "old-client", clientSecret: "old-secret" };
          host.server.addClient(old.clientId, [currentCallback]);
          const { account } = yield* signedIn(host, { client: old });
          yield* host.sql`update executor_stored_oauth_clients set source = 'registered'
            where owner = ${owner}`;
          expect(yield* outcome(host, account)).toEqual({ client: old.clientId });

          yield* refusedForADay(host, account);
          expect(yield* outcome(host, account)).toEqual({ asks: "OAuthClientUnavailable" });
        }),
      ),
    { runs: 1 },
  ),
  "refused-client-is-tried-where-hosts-do-not-matter": property(
    {},
    () =>
      Effect.forEach(
        [[], [{ ...operator, server: elsewhereServer, defaultScopes: ["admin"] }]],
        (firstPartyClients) =>
          withOAuthCallbackHost(
            (host) =>
              Effect.gen(function* () {
                host.server.describeElsewhere({
                  token_endpoint: `${elsewhere}/token`,
                  registration_endpoint: `${elsewhere}/register`,
                });
                const declares = {
                  discover: `${elsewhere}/mcp`,
                  authorizationServerMetadataUrl: `${elsewhere}/metadata`,
                };
                const own = (clientId: string, save: boolean) => {
                  host.server.addClient(clientId, [currentCallback]);
                  return {
                    declares,
                    client: { clientId, clientSecret: `${clientId}-secret`, save },
                  };
                };
                const { account } = yield* signedIn(host, own("old-client", false));
                yield* signedIn(host, own("elsewhere-client-1", true));
                yield* refusedForADay(host, account);
                expect(yield* outcome(host, account, declares)).toEqual({ client: "old-client" });
              }),
            { hosts: unreached, firstPartyClients },
          ),
        { discard: true },
      ),
    { runs: 1 },
  ),
  "own-client-permissions-are-known": property(
    { allowed: Schema.Literals(["read", "write"]) },
    ({ allowed }) =>
      Effect.forEach(
        [unreached, ["files.api.service.test"]],
        (hosts) =>
          withHosts(
            hosts,
            (host) =>
              Effect.gen(function* () {
                const connect = (clientId: string, save: boolean) => {
                  host.server.addClient(clientId, [currentCallback]);
                  const client = { clientId, clientSecret: `${clientId}-secret`, save };
                  return signedIn(host, { client });
                };
                const reached = hosts !== unreached;
                const entered = yield* connect("entered-client", false);
                const single = yield* connect("single-client", false);
                yield* host.rewriteGrant(single.account, (grant) => ({
                  ...grant,
                  connectionClient: {},
                }));
                for (const { account, client } of [entered, single])
                  yield* reconnects(host, account, reached ? operator.clientId : client);
                const saved = yield* connect("saved-client", true);
                const ownScopes = host.server.askedScopes();
                yield* reconnects(host, saved.account, saved.client);

                yield* host.rewriteGrant(saved.account, asOperators);
                const other = yield* host.setup({ owner, account: saved.account });
                if (reached) {
                  expect(other).toMatchObject({ mode: "automatic", scopes: [allowed] });
                  expect(other.ownClient).toEqual({ scopes: ownScopes, userScopes: [] });
                  yield* reconnects(host, saved.account, operator.clientId);
                } else {
                  expect(other).toMatchObject({ mode: "client-required", scopes: ownScopes });
                  expect(other).not.toHaveProperty("firstParty");
                }
              }),
            { ...operator, defaultScopes: [allowed] },
          ),
        { discard: true },
      ),
    { runs: 1, regressions: { read: { allowed: "read" }, write: { allowed: "write" } } },
  ),
  "unrecorded-hosts-leave-the-client-open": property(
    { reached: Schema.Boolean },
    ({ reached }) =>
      withHosts(
        reached ? ["files.api.service.test"] : unreached,
        (host) =>
          Effect.gen(function* () {
            const connect = (clientId: string, save: boolean) => {
              host.server.addClient(clientId, [currentCallback]);
              const client = { clientId, clientSecret: `${clientId}-secret`, save };
              return signedIn(host, { client });
            };
            const own = { scopes: scopesSupported, userScopes: [] };
            const entered = yield* connect("entered-client", false);
            yield* forgetHosts(host, entered.account);
            expect(yield* host.setup({ owner, account: entered.account })).toMatchObject({
              scopes: ["read"],
              ownClient: { ...own, uncertain: true },
            });
            expect(yield* outcome(host, entered.account)).toEqual({
              client: reached ? operator.clientId : entered.client,
            });
            expect(host.server.askedScopes()).toEqual(reached ? ["read"] : scopesSupported);

            const saved = yield* connect("saved-client", true);
            yield* forgetHosts(host, saved.account);
            const kept = yield* reconnects(host, saved.account, saved.client);
            expect(kept.ownClient).toEqual({ ...own, current: true, uncertain: true });

            yield* host.rewriteGrant(saved.account, asOperators);
            yield* forgetHosts(host, saved.account);
            const operated = yield* host.setup({ owner, account: saved.account });
            expect(operated.ownClient).toEqual(own);

            host.server.advertise({ authMethods: ["none"], documents: true });
            host.server.addClient(clientDocument, [currentCallback]);
            expect(yield* host.setup({ owner, account: saved.account })).toMatchObject({
              scopes: ["read"],
              ownClient: { ...own, uncertain: true },
            });
            expect(yield* outcome(host, saved.account)).toEqual({
              client: reached ? operator.clientId : clientDocument,
            });
            expect(host.server.askedScopes()).toEqual(reached ? ["read"] : scopesSupported);
          }),
        { ...operator, defaultScopes: ["read"] },
      ),
    { runs: 1, regressions: { reached: { reached: true }, "not reached": { reached: false } } },
  ),
  "refused-client-is-not-counted": property(
    {},
    () =>
      withHosts(
        ["files.api.service.test"],
        (host) =>
          Effect.gen(function* () {
            host.server.advertise({ token: `${service}/token?earlier` });
            const { account, client } = yield* signedIn(host);
            expect(client).not.toBe(operator.clientId);
            host.server.advertise({ token: `${service}/token` });
            expect(yield* reconnects(host, account, client)).toMatchObject({
              scopes: scopesSupported,
            });

            yield* refusedForADay(host, account);
            expect(yield* reconnects(host, account, operator.clientId)).toMatchObject({
              scopes: ["read"],
            });
          }),
        { ...operator, defaultScopes: ["read"] },
      ),
    { runs: 1 },
  ),
  "unlisted-client-is-counted-on-reconnect": property(
    {},
    () =>
      withHosts(
        ["files.api.service.test"],
        (host) =>
          Effect.gen(function* () {
            const own = { clientId: "own-client", clientSecret: "own-secret" };
            host.server.addClient(own.clientId, [currentCallback]);
            const { account } = yield* signedIn(host, { client: own });
            expect(yield* host.setup({ owner, account })).not.toHaveProperty("firstParty");

            yield* host.rewriteGrant(account, asOperators);
            const setup = yield* reconnects(host, account, operator.clientId);
            expect(setup).toMatchObject({
              scopes: ["read"],
              firstParty: { label: operator.label },
              ownClient: { scopes: scopesSupported, userScopes: [] },
            });
          }),
        { ...operator, defaultScopes: ["read"], unlisted: true },
      ),
    { runs: 1 },
  ),
  "reachable-app-keeps-one-click": property(
    {},
    () =>
      Effect.forEach(
        [
          undefined,
          [],
          ["files.api.service.test"],
          ["*.api.service.test"],
          ["mcp.elsewhere.test", "files.api.service.test"],
        ],
        (hosts) =>
          withHosts(hosts, (host) =>
            Effect.gen(function* () {
              expect(yield* outcome(host), String(hosts)).toEqual({ client: operator.clientId });
              const first = yield* signedIn(host);
              expect(yield* host.grant(first.account)).toMatchObject(operatorGrant);
              expect((yield* signedIn(host, { account: first.account })).client).toBe(
                operator.clientId,
              );
              expect(host.server.registrations()).toBe(1);
            }),
          ),
        { discard: true },
      ),
    { runs: 1 },
  ),
});
