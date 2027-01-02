import { createHash } from "node:crypto";
import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { emptyDatabase } from "@executor-js/lab";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { httpsOnlyUrlPolicy } from "@executor-js/utils/url-policy";
import { AccountId, AppId, BuildId } from "../src/contracts/shared.ts";
import { Provider } from "../src/contracts/provider.ts";
import { BuiltApp } from "../src/contracts/runtime.ts";
import { CurrentActor, createExecutor, makeExecutorStorage, runtimeAdapter } from "../src/core.ts";
import type { Executor } from "../src/contracts/executor.ts";
import type { FirstPartyOAuthClient } from "../src/contracts/oauth.ts";
import { appRuntime } from "../src/implementation/app-runtime.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { StoredAccount } from "../src/contracts/storage.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeOAuth } from "../src/implementation/oauth.ts";
import { resolveWithDegraded, type InvocationSnapshot } from "../src/implementation/tools.ts";
import { registeredClientKey } from "../src/implementation/stored-oauth-client-credentials.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { markdownRefusals } from "../src/markdown.ts";
import { memoryRegistry, memoryRepositories } from "../src/testing.ts";

export const service = "https://mcp.service.test";
export const resource = `${service}/mcp`;
export const elsewhere = "https://elsewhere.test";
export const xTokenAddress = "https://api.x.com/2/oauth2/token";
export const currentCallback = "https://executor.test/api/oauth/callback";
export const clientDocument = "https://executor.test/oauth/client";
export const previousCallback = "https://v2.executor.test/api/oauth/callback";
export const scopesSupported = ["read", "write"] as const;

const secret = "0".repeat(64);
const method = "oauth";
const requirement = "service";

export interface Advertised {
  readonly authMethods: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<string>;
  readonly registers: boolean;
  readonly documents?: boolean;
  readonly token?: string;
  readonly unavailable?: "refuses" | "unreachable" | undefined;
}

export interface ElsewhereRequest {
  readonly path: string;
  readonly client: string | null;
}

export type RenewalAnswer =
  | "accepted"
  | "client rejected"
  | "token refused"
  | "request refused"
  | "address missing"
  | "address removed"
  | "sign-in ended"
  | "unavailable"
  | "rate limited"
  | "unreadable";

const standInServer = () => {
  let renewal: RenewalAnswer = "accepted";
  let lifetime = 3600;
  let advertised: Advertised = {
    authMethods: ["client_secret_post", "client_secret_basic"],
    scopes: scopesSupported,
    registers: true,
  };
  let asked: ReadonlyArray<string> = [];
  const clients = new Map<string, ReadonlyArray<string>>();
  const codes = new Map<string, { readonly client: string; readonly redirect: string }>();
  const tokenRequests: Array<{ readonly grant: string; readonly redirect: string | null }> = [];
  let issued = 0;
  let elsewhereMetadata: Record<string, unknown> = {};
  const elsewhereRequests: Array<ElsewhereRequest> = [];
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const published = () => ({
    issuer: service,
    authorization_endpoint: `${service}/authorize`,
    token_endpoint: advertised.token ?? `${service}/token`,
    ...(advertised.registers ? { registration_endpoint: `${service}/register` } : {}),
    ...(advertised.documents === true ? { client_id_metadata_document_supported: true } : {}),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: advertised.authMethods,
    scopes_supported: advertised.scopes,
  });
  const answerElsewhere = async (url: URL, request: Request): Promise<Response> => {
    if (url.pathname === "/mcp") return new Response(null, { status: 401 });
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json({
        resource: `${elsewhere}/mcp`,
        authorization_servers: [service],
        scopes_supported: advertised.scopes,
      });
    if (url.pathname === "/metadata") return json({ ...published(), ...elsewhereMetadata });
    if (url.pathname === "/register") {
      const sent = (await request.json()) as { readonly redirect_uris?: ReadonlyArray<string> };
      issued += 1;
      const client = `elsewhere-client-${issued}`;
      clients.set(client, sent.redirect_uris ?? []);
      return json(
        {
          client_id: client,
          client_secret: `${client}-secret`,
          token_endpoint_auth_method: "client_secret_post",
          redirect_uris: sent.redirect_uris,
        },
        201,
      );
    }
    const form = new URLSearchParams(await request.text());
    elsewhereRequests.push({ path: url.pathname, client: form.get("client_id") });
    return url.pathname === "/token"
      ? json({
          access_token: "elsewhere-access",
          token_type: "Bearer",
          refresh_token: "elsewhere-refresh",
          expires_in: lifetime,
        })
      : new Response(null, { status: 200 });
  };
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url === xTokenAddress ? `${service}/token` : request.url);
    if (url.origin === elsewhere) return answerElsewhere(url, request);
    if (url.origin !== service) return new Response(null, { status: 404 });
    if (url.pathname === "/mcp")
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${service}/.well-known/oauth-protected-resource/mcp"`,
        },
      });
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp")
      return json({
        resource,
        authorization_servers: [service],
        scopes_supported: advertised.scopes,
      });
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      if (advertised.unavailable === "unreachable") throw new TypeError("fetch failed");
      return advertised.unavailable === undefined
        ? json(published())
        : new Response(null, { status: 503 });
    }
    if (url.pathname === "/register" && request.method === "POST") {
      const sent = (await request.json()) as {
        readonly redirect_uris?: ReadonlyArray<string>;
        readonly token_endpoint_auth_method?: string;
      };
      const secretless = sent.token_endpoint_auth_method === "none";
      issued += 1;
      const client = `client-${issued}`;
      clients.set(client, sent.redirect_uris ?? []);
      return json(
        {
          client_id: client,
          token_endpoint_auth_method: sent.token_endpoint_auth_method,
          ...(secretless ? {} : { client_secret: `${client}-secret` }),
          redirect_uris: sent.redirect_uris,
          grant_types: ["authorization_code", "refresh_token"],
        },
        201,
      );
    }
    if (url.pathname === "/token" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      const grant = form.get("grant_type") ?? "";
      tokenRequests.push({ grant, redirect: form.get("redirect_uri") });
      if (grant === "refresh_token") {
        if (renewal === "client rejected") return json({ error: "invalid_client" }, 401);
        if (renewal === "sign-in ended") return json({ error: "invalid_grant" }, 400);
        if (renewal === "token refused" || renewal === "request refused")
          return json(
            {
              error: "invalid_request",
              error_description:
                renewal === "token refused"
                  ? "Value passed for the token was invalid."
                  : "Value passed for the redirect uri was invalid.",
            },
            400,
          );
        if (renewal === "address missing") return new Response("Not found", { status: 404 });
        if (renewal === "address removed") return new Response("Gone", { status: 410 });
        if (renewal === "unavailable") return new Response("Unavailable", { status: 503 });
        if (renewal === "rate limited") return new Response("Slow down", { status: 429 });
        if (renewal === "unreadable") return new Response("Bad request", { status: 400 });
        return json({
          access_token: `renewed-${tokenRequests.length}`,
          token_type: "Bearer",
          expires_in: lifetime,
        });
      }
      const code = codes.get(form.get("code") ?? "");
      if (code === undefined || code.redirect !== form.get("redirect_uri"))
        return json({ error: "invalid_grant" }, 400);
      codes.delete(form.get("code") ?? "");
      return json({
        access_token: `access-${code.client}`,
        token_type: "Bearer",
        refresh_token: `refresh-${code.client}`,
        expires_in: lifetime,
      });
    }
    return new Response(null, { status: 404 });
  };
  const http = HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.flatMap((web) => Effect.promise(() => answer(web))),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      Effect.orDie,
    ),
  );
  const approve = (authorizationUrl: string) => {
    const sent = new URL(authorizationUrl).searchParams;
    asked = (sent.get("scope") ?? "").split(" ");
    const client = sent.get("client_id") ?? "";
    const redirect = sent.get("redirect_uri") ?? "";
    if (!(clients.get(client) ?? []).includes(redirect))
      return { refused: "redirect_uri is not registered for this client", redirect } as const;
    const code = `code-${codes.size + 1}-${client}`;
    codes.set(code, { client, redirect });
    const back = new URL(redirect);
    back.searchParams.set("code", code);
    back.searchParams.set("state", sent.get("state") ?? "");
    return { callbackUrl: back.href, redirect } as const;
  };
  return {
    http,
    approve,
    advertise: (change: Partial<Advertised>) => {
      advertised = { ...advertised, ...change };
    },
    answerRenewals: (answer: RenewalAnswer) => {
      renewal = answer;
    },
    tokensLast: (seconds: number) => {
      lifetime = seconds;
    },
    forgetClient: (client: string) => clients.delete(client),
    addClient: (client: string, redirects: ReadonlyArray<string>) => clients.set(client, redirects),
    registered: (client: string) => clients.get(client),
    registrations: () => clients.size,
    askedScopes: () => asked,
    tokenRequests: () => [...tokenRequests],
    describeElsewhere: (change: Record<string, unknown>) => {
      elsewhereMetadata = change;
    },
    elsewhereRequests: () => [...elsewhereRequests],
  };
};

const runtimeFor = (
  declared: () => Readonly<Record<string, unknown>>,
  hosts: ReadonlyArray<string> | undefined,
) => ({
  name: "runtime.stand-in",
  loadBuild: () => Effect.die(new Error("The stand-in runtime keeps no builds")),
  build: () =>
    Schema.decodeUnknownEffect(BuiltApp)({
      build: BuildId.make(`bld_${crypto.randomUUID()}`),
      requirements: {
        accounts: {
          app: {},
          user: {
            [requirement]: {
              definition: {
                name: "Service",
                ...(hosts === undefined ? {} : { hosts }),
                auth: {
                  [method]: {
                    type: "oauth2",
                    ...declared(),
                    response: {
                      type: "object",
                      properties: { access_token: { type: "string" } },
                      required: ["access_token"],
                    },
                  },
                },
              },
              cardinality: "one",
            },
          },
        },
      },
    }).pipe(Effect.orDie),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stand-in runtime runs no tools")),
});

export type SignInResult =
  | {
      readonly kind: "completed";
      readonly account: string;
      readonly redirect: string;
      readonly client: string;
    }
  | { readonly kind: "refused"; readonly reason: string; readonly redirect: string };

export interface OAuthCallbackHost {
  readonly executor: Executor;
  readonly sql: SqlClient.SqlClient;
  readonly server: ReturnType<typeof standInServer>;
  readonly signIn: (input: {
    readonly owner: string;
    readonly account?: string;
    readonly redirectUri?: string;
    readonly declares?: Readonly<Record<string, unknown>>;
    readonly saved?: string;
    readonly client?: {
      readonly clientId: string;
      readonly clientSecret?: string;
      readonly save?: boolean;
    };
  }) => Effect.Effect<SignInResult, unknown>;
  readonly anotherPerson: () => Effect.Effect<void, unknown>;
  readonly grant: (account: string) => Effect.Effect<Record<string, unknown>, unknown>;
  readonly rewriteGrant: (
    account: string,
    change: (grant: Record<string, unknown>) => Record<string, unknown>,
  ) => Effect.Effect<void, unknown>;
  readonly asMigrated: (input: {
    readonly owner: string;
    readonly account: string;
    readonly key?: { readonly scopes: ReadonlyArray<string>; readonly authMethod: string };
  }) => Effect.Effect<string, unknown>;
  readonly setup: (input: {
    readonly owner: string;
    readonly account: string;
  }) => Effect.Effect<Record<string, unknown>, unknown>;
  readonly run: (
    account: string,
    rejected?: boolean,
  ) => Effect.Effect<Record<string, unknown>, unknown>;
  readonly resolveSlot: (
    accounts: ReadonlyArray<string>,
    cardinality: "one" | "many",
  ) => Effect.Effect<
    {
      readonly resolved: ReadonlyArray<string>;
      readonly degraded: ReadonlyArray<{ readonly account: string; readonly tag: string }>;
    },
    unknown
  >;
  readonly checkSlot: (
    accounts: ReadonlyArray<string>,
    cardinality: "one" | "many",
  ) => Effect.Effect<"ready" | "partial", unknown>;
  readonly storedClients: (owner: string) => Effect.Effect<
    ReadonlyArray<{
      readonly id: string;
      readonly source: string;
      readonly automatic_key: string | null;
    }>,
    unknown
  >;
}

export interface OAuthCallbackHostOptions {
  readonly hosts?: ReadonlyArray<string> | undefined;
  readonly firstPartyClients?: ReadonlyArray<FirstPartyOAuthClient>;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const withOAuthCallbackHost = <A, E>(
  use: (host: OAuthCallbackHost) => Effect.Effect<A, E>,
  { hosts, firstPartyClients = [] }: OAuthCallbackHostOptions = {},
): Effect.Effect<A, unknown> =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const server = standInServer();
    const discovers = { discover: resource };
    let declared: Readonly<Record<string, unknown>> = discovers;
    const oauth = {
      httpClient: server.http,
      clientName: "Executor test",
      urlPolicy: httpsOnlyUrlPolicy,
      clientMetadataUrl: clientDocument,
      previousRedirectUris: [previousCallback],
      firstPartyClients,
    };
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make(secret),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter(
        (yield* appRuntime(runtimeFor(() => declared, hosts) as never)) as never,
      ),
      registry: memoryRegistry(),
      origin: "https://v2.executor.test",
      oauth,
    } as never);
    const credentials = yield* aesGcmCredentials(Redacted.make(secret), globalThis.crypto);
    const hosted = yield* hostCrypto;
    const apps = new Map<string, string>();
    const appOf = (owner: string, declares: Readonly<Record<string, unknown>> = discovers) =>
      Effect.gen(function* () {
        const key = JSON.stringify([owner, declares]);
        const known = apps.get(key);
        if (known !== undefined) return known;
        declared = declares;
        const deployed = (yield* executor.apps.deploy({
          owner,
          name: `Service app ${apps.size + 1}`,
          files: [
            { path: "index.ts", content: "export default {}" },
            {
              path: "package.json",
              content: JSON.stringify({ type: "module", dependencies: { apps: "0.0.1" } }),
            },
          ],
        } as never)) as unknown as { readonly app: { readonly id: string } };
        apps.set(key, deployed.app.id);
        return deployed.app.id;
      });
    const decryptJson = (identity: string, bytes: Uint8Array) =>
      credentials
        .decrypt(identity as never, Redacted.make(bytes))
        .pipe(Effect.map((value) => Redacted.value(value) as Record<string, unknown>));
    const encryptJson = (identity: string, value: Record<string, unknown>) =>
      credentials.encrypt(identity as never, Redacted.make(value as never));
    const grantRow = (account: string) =>
      sql<{ readonly encrypted: Uint8Array }>`select encrypted from executor_oauth_grants
        where id = ${account}`.pipe(Effect.map((rows) => rows[0]?.encrypted ?? new Uint8Array()));
    const grant = (account: string) =>
      grantRow(account).pipe(Effect.flatMap((bytes) => decryptJson(account, bytes)));
    const rewriteGrant = (
      account: string,
      change: (grant: Record<string, unknown>) => Record<string, unknown>,
    ) =>
      Effect.gen(function* () {
        const encrypted = yield* encryptJson(account, change(yield* grant(account)));
        yield* sql`update executor_oauth_grants set encrypted = ${encrypted} where id = ${account}`;
      });
    const host: OAuthCallbackHost = {
      executor,
      sql,
      server,
      signIn: ({ owner, account, redirectUri, declares, saved, client: entered }) =>
        Effect.gen(function* () {
          const app = yield* appOf(owner, declares);
          const connection = (yield* executor.accountConnections.create({
            owner,
            target: { app, requirement },
            ...(account === undefined ? {} : { account }),
          } as never)) as unknown as { readonly id: string };
          const started = (yield* executor.accountConnections.startOAuth({
            connection: connection.id,
            owner,
            method,
            redirectUri: redirectUri ?? currentCallback,
            ...(saved === undefined ? {} : { client: { id: saved } }),
            ...(entered === undefined
              ? {}
              : {
                  client: {
                    clientId: entered.clientId,
                    ...(entered.clientSecret === undefined
                      ? {}
                      : { clientSecret: Redacted.make(entered.clientSecret) }),
                    ...(entered.save === false ? {} : { save: true }),
                  },
                }),
          } as never)) as unknown as {
            readonly status: string;
            readonly authorizationUrl: string;
          };
          const approved = server.approve(started.authorizationUrl);
          if ("refused" in approved)
            return { kind: "refused", reason: approved.refused, redirect: approved.redirect };
          const completed = (yield* executor.accountConnections.completeOAuth({
            connection: connection.id,
            owner,
            callbackUrl: Redacted.make(approved.callbackUrl),
          } as never)) as unknown as { readonly id: string };
          const client = new URL(started.authorizationUrl).searchParams.get("client_id") ?? "";
          return { kind: "completed", account: completed.id, redirect: approved.redirect, client };
        }),
      anotherPerson: () => sql`delete from executor_oauth_grants`.pipe(Effect.asVoid),
      grant,
      rewriteGrant,
      asMigrated: ({ owner, account, key }) =>
        Effect.gen(function* () {
          const signedIn = yield* grant(account);
          const { client_id, client_secret } = signedIn.client as {
            readonly client_id: string;
            readonly client_secret?: string;
          };
          const used = signedIn.oauthClient as string;
          const moved = `oac_${`${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "")}`;
          const automaticKey =
            key === undefined
              ? null
              : yield* registeredClientKey((value) => Effect.succeed(sha256(value)), {
                  owner: owner as never,
                  issuer: service,
                  callback: previousCallback,
                  scopes: key.scopes,
                  tokenEndpointAuthMethod: key.authMethod,
                  grantTypes: ["authorization_code", "refresh_token"],
                });
          const encrypted = yield* encryptJson(moved, {
            client_id,
            ...(client_secret === undefined ? {} : { client_secret }),
          });
          yield* sql`update executor_stored_oauth_clients
            set id = ${moved}, source = 'manual', automatic_key = ${automaticKey},
              confirmed = true, encrypted = ${encrypted}
            where id = ${used}`;
          yield* sql`update executor_stored_oauth_client_credentials set client = ${moved}
            where client = ${used}`;
          yield* rewriteGrant(
            account,
            ({ redirectUri: _sent, oauthClient: _used, ...kept }) => kept,
          );
          return moved;
        }),
      setup: ({ owner, account }) =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly provider: string }>`select provider
            from executor_accounts where id = ${account}`;
          return (yield* executor.accountConnections.oauthSetup({
            owner,
            provider: row?.provider,
            method,
            redirectUri: currentCallback,
            account,
          } as never)) as unknown as Record<string, unknown>;
        }),
      run: (id, rejected = false) =>
        Effect.gen(function* () {
          const db = database(storage);
          const row = yield* db.findFirst("accounts", {
            join: (b) => b.providerDefinition(),
            where: (b) => b("id", "=", AccountId.make(id)),
          });
          if (row === null) return yield* Effect.die(new Error("The account is missing"));
          const account = yield* Schema.decodeUnknownEffect(StoredAccount)(row);
          const { definition } = yield* Schema.decodeUnknownEffect(Provider)(
            row.providerDefinition,
          );
          const resolver = makeOAuth(db, credentials, hosted, oauth);
          const app = { id: AppId.make("app_one"), owner: account.owner };
          if (rejected)
            return Redacted.value(
              (yield* resolver.renewRejected(
                { kind: "run", app },
                account,
                definition,
                (yield* grant(id)).fields as never,
              )).fields,
            );
          const [resolved] = yield* resolver.resolveSelected(
            { kind: "run", app },
            [{ account, provider: definition, user: true, appUses: [] }],
            Effect.succeed(undefined),
          );
          return { ...resolved?.(definition).fields };
        }),
      resolveSlot: (ids, cardinality) =>
        Effect.gen(function* () {
          const db = database(storage);
          const rows = yield* db.findMany("accounts", {
            join: (b) => b.providerDefinition(),
            where: (b) =>
              b(
                "id",
                "in",
                ids.map((id) => AccountId.make(id)),
              ),
          });
          const byId = new Map(rows.map((row) => [row.id, row] as const));
          const stored: Array<StoredAccount> = [];
          let definition: Provider["definition"] | undefined;
          for (const id of ids) {
            const row = byId.get(AccountId.make(id));
            if (row === undefined) return yield* Effect.die(new Error(`Missing account ${id}`));
            stored.push(yield* Schema.decodeUnknownEffect(StoredAccount)(row));
            definition ??= (yield* Schema.decodeUnknownEffect(Provider)(row.providerDefinition))
              .definition;
          }
          if (definition === undefined) return { resolved: [], degraded: [] };
          const resolver = makeOAuth(db, credentials, hosted, oauth);
          const state = {
            app: { id: AppId.make("app_one"), owner: stored[0]!.owner },
            version: { id: "ver_one" },
            scope: "user",
            selections: [
              {
                slot: requirement,
                required: { scope: "user", cardinality, definition },
                accounts: stored,
              },
            ],
          } as unknown as InvocationSnapshot;
          const result = yield* resolveWithDegraded(
            state,
            resolver.resolveSelected,
            resolver.resolveSelectedEach,
          );
          const slot = Redacted.value(result.context.accounts).user?.[requirement];
          const resolved =
            slot === undefined ? [] : "id" in slot ? [slot.id] : slot.map((entry) => entry.id);
          return {
            resolved,
            degraded: result.degraded.map(({ account, error }) => ({
              account: account.id,
              tag: error._tag,
            })),
          };
        }),
      checkSlot: (ids, cardinality) =>
        Effect.gen(function* () {
          const db = database(storage);
          const rows = yield* db.findMany("accounts", {
            join: (b) => b.providerDefinition(),
            where: (b) =>
              b(
                "id",
                "in",
                ids.map((id) => AccountId.make(id)),
              ),
          });
          const byId = new Map(rows.map((row) => [row.id, row] as const));
          const stored: Array<StoredAccount> = [];
          let definition: Provider["definition"] | undefined;
          for (const id of ids) {
            const row = byId.get(AccountId.make(id));
            if (row === undefined) return yield* Effect.die(new Error(`Missing account ${id}`));
            stored.push(yield* Schema.decodeUnknownEffect(StoredAccount)(row));
            definition ??= (yield* Schema.decodeUnknownEffect(Provider)(row.providerDefinition))
              .definition;
          }
          if (definition === undefined) return "ready" as const;
          const resolver = makeOAuth(db, credentials, hosted, oauth);
          return yield* resolver.usableSelected([
            { required: { cardinality, definition }, accounts: stored },
          ]);
        }),
      storedClients: (owner) =>
        sql<{
          readonly id: string;
          readonly source: string;
          readonly automatic_key: string | null;
        }>`select id, source, automatic_key from executor_stored_oauth_clients
          where owner = ${owner} order by created_at, id`,
    };
    return yield* use(host);
  }).pipe(
    Effect.provideService(CurrentActor, "user_oauth_callbacks" as never),
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(emptyDatabase(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
