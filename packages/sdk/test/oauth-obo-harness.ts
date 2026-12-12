import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeControlledClock, type ControlledClock } from "@executor-js/lab";
import { httpsOnlyUrlPolicy } from "@executor-js/utils/url-policy";
import { oauth2, type OAuth2Config } from "apps";
import { Clock, Effect, Layer, Redacted, Result, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { SubjectAccountConsent, type ResourceLifecycle } from "../src/contracts/executor.ts";
import type { OAuthClientId, OAuthOptions } from "../src/contracts/oauth.ts";
import type { NewFormatRequirement } from "../src/contracts/new-format-accounts.ts";
import { ProviderDefinition } from "../src/contracts/provider.ts";
import {
  AppCodeId,
  AppId,
  HttpUrl,
  OwnerId,
  ProviderId,
  type AccountId,
} from "../src/contracts/shared.ts";
import { makeAccountConnections } from "../src/implementation/account-connections.ts";
import { makeAccounts, ownedAccount } from "../src/implementation/accounts.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeOAuth } from "../src/implementation/oauth.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";

export const ownerA = Schema.decodeSync(OwnerId)("owner_a");
export const ownerB = Schema.decodeSync(OwnerId)("owner_b");
export const appA = Schema.decodeSync(AppId)("app_obo_a");
export const appB = Schema.decodeSync(AppId)("app_obo_b");
export const notShown = "no token endpoint shown";
export const second = 1_000;
export const minute = 60 * second;

const startTime = 2_500_000_000_000;
const apps = [
  { id: appA, owner: ownerA, code: "code_obo_a", name: "OBO App A", slug: "obo-app-a" },
  { id: appB, owner: ownerB, code: "code_obo_b", name: "OBO App B", slug: "obo-app-b" },
];

export interface TokenRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly form: Readonly<Record<string, string>>;
}

export interface MockTokenReply {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type TokenServer = (request: TokenRequest) => MockTokenReply;

export const issued = (tokens: Readonly<Record<string, unknown>>): MockTokenReply => ({
  status: 200,
  body: { token_type: "Bearer", ...tokens },
});

export const refused = (
  error: string,
  description?: string,
  response: { readonly status?: number; readonly headers?: Readonly<Record<string, string>> } = {},
): MockTokenReply => ({
  status: response.status ?? 400,
  body: { error, ...(description === undefined ? {} : { error_description: description }) },
  ...(response.headers === undefined ? {} : { headers: response.headers }),
});

export const unknownEndpoint = refused("not_found", undefined, { status: 404 });

const accessTokenResponse = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
  additionalProperties: false,
};

export const oauthMethod = (config: OAuth2Config) => ({
  type: "oauth2",
  ...oauth2(config).config,
  response: accessTokenResponse,
  request: [{ in: "header", name: "authorization", value: ["Bearer ", { field: "access_token" }] }],
});

export const secretsMethod = (fields: ReadonlyArray<string>) => ({
  type: "secrets",
  label: "Token",
  fields: {
    type: "object",
    properties: Object.fromEntries(fields.map((field) => [field, { type: "string" }])),
    required: fields,
  },
});

export const providerDefinition = (name: string, auth: Readonly<Record<string, unknown>>) =>
  Schema.decodeUnknownSync(ProviderDefinition)({ name, hosts: ["api.downstream.example"], auth });

interface HarnessOptions {
  readonly server: TokenServer;
  readonly firstPartyClients?: OAuthOptions["firstPartyClients"];
  readonly during?: (request: TokenRequest) => Effect.Effect<void>;
}

const tokenServerClient = ({ server, during }: HarnessOptions) => {
  const requests: Array<TokenRequest> = [];
  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const sent = request.body._tag === "Raw" ? request.body.body : undefined;
      if (!(sent instanceof ReadableStream))
        return yield* Effect.die(new Error("Expected a token request with a streamed body"));
      const body = yield* Effect.promise(() => new Response(sent).text());
      const received: TokenRequest = {
        url: url.toString(),
        headers: request.headers,
        form: Object.fromEntries(new URLSearchParams(body)),
      };
      requests.push(received);
      if (during !== undefined) yield* during(received);
      const reply = server(received);
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { "content-type": "application/json", ...reply.headers },
        }),
      );
    }),
  );
  return { client, requests };
};

export const setupDb = Effect.gen(function* () {
  const context = yield* Layer.build(
    Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  );
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    return {
      sql,
      db: database(storage),
      credentials: yield* aesGcmCredentials(Redacted.make("01".repeat(32)), globalThis.crypto),
      crypto: yield* hostCrypto,
    };
  }).pipe(Effect.provide(context));
});

type SharedDb = Effect.Success<typeof setupDb>;

interface Connecting {
  readonly owner?: OwnerId;
  readonly app?: AppId;
  readonly slot: string;
}

interface ConnectingOAuth extends Connecting {
  readonly method: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly saveClient?: boolean;
  readonly storedClient?: OAuthClientId;
  readonly subjectAccount?: AccountId | undefined;
  readonly reconnectAccount?: AccountId;
  readonly browserConsent?: boolean;
  readonly confirmedTokenEndpoint?: string;
}

const clientOf = ({ clientId, clientSecret, saveClient, storedClient }: ConnectingOAuth) => {
  if (storedClient !== undefined) return { client: { id: storedClient } };
  if (clientId === undefined || clientSecret === undefined) return {};
  return {
    client: {
      clientId,
      clientSecret: Redacted.make(clientSecret),
      ...(saveClient === true ? { save: true } : {}),
    },
  };
};

const resetDb = ({ sql }: SharedDb) =>
  Effect.gen(function* () {
    const tables = yield* sql<{ readonly tablename: string }>`
      SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tablename LIKE 'executor\_%'`;
    yield* sql.unsafe(`TRUNCATE TABLE ${tables.map((table) => table.tablename).join(", ")} CASCADE`)
      .unprepared;
  });

const makeHarness = (shared: SharedDb, options: HarnessOptions, clock: ControlledClock) =>
  Effect.gen(function* () {
    const { sql, db, credentials, crypto } = shared;
    yield* resetDb(shared);
    const advisoryLocksAtSave: Array<number> = [];
    const useRefused = new Set<AccountId>();
    const { client, requests } = tokenServerClient(options);
    const requirements = new Map<string, NewFormatRequirement>();
    const links = new Set<string>();
    const every = (accounts: ReadonlyArray<{ readonly id: AccountId }>) =>
      new Set(accounts.map((account) => account.id));
    const used = (
      accounts: ReadonlyArray<{ readonly id: AccountId }>,
      appUses: ReadonlyArray<{ readonly account: { readonly id: AccountId } }>,
    ) => every([...accounts, ...appUses.map((use) => use.account)]);
    const lifecycle: ResourceLifecycle = {
      userLinks: () => Effect.succeed([]),
      appLinks: () => Effect.succeed([]),
      sourceActorLost: () => Effect.void,
      appResolving: (_app, accounts, appUses) => Effect.succeed(used(accounts, appUses)),
      appsResolving: (_owner, resolving) =>
        Effect.succeed(resolving.map((app) => Result.succeed(used(app.accounts, app.appUses)))),
      removalResolving: (_app, accounts, appUses) => Effect.succeed(used(accounts, appUses)),
      accountsResolving: (accounts) =>
        Effect.succeed(every(accounts.filter((account) => !useRefused.has(account.id)))),
      connectionCompleting: () =>
        sql<{ readonly held: number }>`
          SELECT count(*)::int AS held FROM pg_locks
            WHERE locktype = 'advisory' AND pid = pg_backend_pid()`.pipe(
          Effect.map((rows) => {
            advisoryLocksAtSave.push(rows[0]?.held ?? 0);
          }),
          Effect.orDie,
        ),
      appCreated: () => Effect.void,
      appRemoving: () => Effect.void,
      appAccountConnected: () => Effect.void,
      accountCreated: () => Effect.void,
      accountRemoving: () => Effect.void,
      newFormatAccounts: {
        requirement: (app, name) => Effect.succeed(requirements.get(`${app.id}:${name}`) ?? null),
        connected: ({ app, account }) =>
          Effect.sync(() => {
            links.add(`${app.id}:${account.id}`);
          }),
        linked: (app, account) => Effect.succeed(links.has(`${app.id}:${account}`)),
      },
    };
    const accounts = makeAccounts(db, credentials, crypto, lifecycle);
    const connections = makeAccountConnections(db, credentials, crypto, lifecycle);
    const oauth = makeOAuth(
      db,
      credentials,
      crypto,
      {
        httpClient: client,
        clientName: "Executor Test",
        urlPolicy: httpsOnlyUrlPolicy,
        firstPartyClients: options.firstPartyClients ?? [],
      },
      lifecycle,
    );
    for (const app of apps)
      yield* db.create("apps", {
        id: app.id,
        code: Schema.decodeSync(AppCodeId)(app.code),
        repository: null,
        owner: app.owner,
        name: app.name,
        activeDeployment: null,
        copiedFrom: null,
        createdAt: new Date(startTime),
        slug: Schema.decodeSync(AppSlug)(app.slug),
      });

    const openConnection = (input: Connecting & { readonly reconnectAccount?: AccountId }) =>
      connections.create({
        owner: input.owner ?? ownerA,
        target: { app: input.app ?? appA, requirement: input.slot },
        ...(input.reconnectAccount === undefined ? {} : { account: input.reconnectAccount }),
      });
    const connect = (input: ConnectingOAuth) =>
      Effect.gen(function* () {
        const owner = input.owner ?? ownerA;
        const browser = input.browserConsent ?? true;
        const connection = yield* openConnection(input);
        const form =
          browser && input.confirmedTokenEndpoint === undefined
            ? yield* oauth.connections.oauthSetup({
                owner,
                provider: connection.provider.id,
                method: input.method,
              })
            : undefined;
        const shown =
          input.confirmedTokenEndpoint ??
          (form !== undefined && "tokenEndpoint" in form ? form.tokenEndpoint : undefined);
        return yield* oauth.connections
          .startOAuth({
            connection: connection.id,
            owner,
            method: input.method,
            ...clientOf(input),
            ...(input.subjectAccount === undefined ? {} : { subjectAccount: input.subjectAccount }),
            ...(shown === undefined || shown === notShown
              ? {}
              : { confirmedTokenEndpoint: HttpUrl.make(shown) }),
          })
          .pipe(Effect.provideService(SubjectAccountConsent, browser));
      });
    const broker = { id: appA, owner: ownerA };

    return {
      accounts,
      oauthClients: oauth.clients,
      requests,
      advisoryLocksAtSave,
      signInState: (account: AccountId) =>
        accounts.signIn({ owner: ownerA, account }).pipe(Effect.map((signIn) => signIn.state)),
      advance: (milliseconds: number) => clock.advance(milliseconds),
      requestsTo: (url: string) => requests.filter((request) => request.url === url),
      require: (slot: string, definition: ProviderDefinition, app: AppId = appA) =>
        Effect.gen(function* () {
          const provider = Schema.decodeSync(ProviderId)(`prv_${definition.name}`);
          const stored = yield* db.findFirst("providers", { where: (b) => b("id", "=", provider) });
          if (stored === null) yield* db.create("providers", { id: provider, definition });
          else
            yield* db.updateMany("providers", {
              where: (b) => b("id", "=", provider),
              set: { definition },
            });
          requirements.set(`${app}:${slot}`, { scope: "app", provider, definition });
        }),
      connectSecrets: (input: Connecting & { readonly fields: Record<string, string> }) =>
        Effect.gen(function* () {
          const connection = yield* openConnection(input);
          return yield* connections.submit({
            connection: connection.id,
            owner: input.owner ?? ownerA,
            method: "token",
            fields: Redacted.make(input.fields),
          });
        }),
      connect,
      connected: (input: ConnectingOAuth) =>
        connect(input).pipe(
          Effect.flatMap((started) =>
            started.status === "completed"
              ? Effect.succeed(started.account)
              : Effect.die(new Error(`Expected a completed connection, got ${started.status}`)),
          ),
        ),
      signIn: (input: ConnectingOAuth) =>
        Effect.gen(function* () {
          const owner = input.owner ?? ownerA;
          const redirectUri = HttpUrl.make("https://executor.example/oauth/callback");
          const connection = yield* openConnection(input);
          const started = yield* oauth.connections.startOAuth({
            connection: connection.id,
            owner,
            method: input.method,
            redirectUri,
            ...clientOf(input),
          });
          if (started.status !== "redirect")
            return yield* Effect.die(new Error(`Expected a redirect, got ${started.status}`));
          const state = new URL(started.authorizationUrl).searchParams.get("state");
          if (state === null) return yield* Effect.die(new Error("The sign-in URL has no state"));
          return yield* oauth.connections.completeOAuth({
            connection: connection.id,
            owner,
            callbackUrl: Redacted.make(
              HttpUrl.make(`${redirectUri}?code=auth_code_1&state=${encodeURIComponent(state)}`),
            ),
          });
        }),
      savedFields: (account: AccountId) =>
        Effect.gen(function* () {
          const row = yield* db.findFirst("accounts", { where: (b) => b("id", "=", account) });
          if (row === null) return undefined;
          return Redacted.value(
            yield* credentials.decrypt(account, Redacted.make(row.encryptedCredentials)),
          );
        }),
      savedGrant: (account: AccountId) =>
        Effect.gen(function* () {
          const row = yield* db.findFirst("oauthGrants", { where: (b) => b("id", "=", account) });
          if (row === null) return undefined;
          return Redacted.value(yield* credentials.decrypt(account, Redacted.make(row.encrypted)));
        }),
      grantContains: (account: AccountId, text: string) =>
        db
          .findFirst("oauthGrants", { where: (b) => b("id", "=", account) })
          .pipe(Effect.map((row) => row !== null && Buffer.from(row.encrypted).includes(text))),
      refuseUse: (account: AccountId) => {
        useRefused.add(account);
      },
      allowUse: (account: AccountId) => {
        useRefused.delete(account);
      },
      use: (account: AccountId) =>
        Effect.gen(function* () {
          const stored = yield* ownedAccount(db, { account, owner: ownerA });
          const provider = yield* db.findFirst("providers", {
            where: (b) => b("id", "=", stored.provider),
          });
          if (provider === null)
            return yield* Effect.die(new Error("The account's provider is missing"));
          return yield* oauth.resolveSelected({ kind: "run", app: broker }, [
            {
              account: stored,
              provider: Schema.decodeUnknownSync(ProviderDefinition)(provider.definition),
              user: true,
              appUses: [],
            },
          ]);
        }),
      resolve: (account: AccountId) => oauth.brokeredAccounts.resolve({ app: broker, account }),
      renewRejected: (account: AccountId, accessToken: string) =>
        oauth.brokeredAccounts.renewRejected({
          app: broker,
          account,
          rejected: Redacted.make({ access_token: accessToken }),
        }),
    };
  });

export type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

export const withHarness = <A, E, R>(
  shared: SharedDb,
  options: HarnessOptions,
  scenario: (harness: Harness) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(startTime);
    return yield* makeHarness(shared, options, clock).pipe(
      Effect.flatMap(scenario),
      Effect.provideService(Clock.Clock, clock.clock),
    );
  });
