import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { fullAuthority } from "@executor-js/authorization";
import { singleResourceOrigin } from "@executor-js/mcp-auth";
import { makeAuthDatabase } from "@executor-js/mcp-auth/node-database";
import { memoryBlobStore } from "@executor-js/sdk/blobs";
import {
  AppCodeId,
  AppId,
  AppSlug,
  BuildId,
  ProviderDefinition,
  ProviderId,
  VersionId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  HttpUrl,
  type AccountId,
  type OAuthClientId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { httpsOnlyUrlPolicy } from "@executor-js/utils/url-policy";
import { oauth2, type OAuth2Config } from "apps";
import { organization as organizations } from "better-auth/plugins/organization";
import { Clock, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { CurrentPolicy } from "../src/contracts/authorization.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  CurrentOrganization,
  OrganizationId,
  OrganizationMemberId,
  organizationOwner,
} from "../src/contracts/organization.ts";
import { ScheduleWakeup } from "../src/contracts/schedules.ts";
import { connectAccount, oauthSetup, startOAuth } from "../src/implementation/accounts.ts";
import { authOptions } from "../src/implementation/auth.ts";
import { migrateHostedSchemas } from "../src/implementation/migrations.ts";
import { registerOAuthClient } from "../src/implementation/oauth-clients.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { removePersonalAccounts } from "../src/implementation/user-removal.ts";

const origin = "https://executor.example";
const organization = Schema.decodeSync(OrganizationId)("org_obo");
const owner = organizationOwner(organization);
const app = Schema.decodeSync(AppId)("app_obo");
const code = Schema.decodeSync(AppCodeId)("code_obo");
const version = Schema.decodeSync(VersionId)("dpl_obo");
const idpTokenUrl = "https://idp.example/oauth/token";
const serviceTokenUrl = "https://auth.downstream.example/oauth/token";

const members = {
  alice: {
    user: "user_alice",
    member: Schema.decodeSync(OrganizationMemberId)("mem_alice"),
    role: "member",
  },
  bob: {
    user: "user_bob",
    member: Schema.decodeSync(OrganizationMemberId)("mem_bob"),
    role: "member",
  },
  admin: {
    user: "user_admin",
    member: Schema.decodeSync(OrganizationMemberId)("mem_admin"),
    role: "admin",
  },
} as const;
type Member = keyof typeof members;

const method = (config: OAuth2Config) => ({
  type: "oauth2",
  ...oauth2(config).config,
  response: {
    type: "object",
    properties: { access_token: { type: "string" } },
    required: ["access_token"],
    additionalProperties: false,
  },
  request: [{ in: "header", name: "authorization", value: ["Bearer ", { field: "access_token" }] }],
});

const provider = (name: string, config: OAuth2Config) => ({
  provider: Schema.decodeSync(ProviderId)(`prv_${name}`),
  definition: Schema.decodeUnknownSync(ProviderDefinition)({
    name,
    hosts: [`api.${name}.example`],
    auth: { oauth: method(config) },
  }),
  cardinality: "many" as const,
});

interface Exchanging {
  readonly grant: "token_exchange" | "jwt_bearer";
}

const requirements = (exchanging: Exchanging) => {
  const identity = provider("identity", {
    grant: "client_credentials",
    tokenUrl: idpTokenUrl,
    tokenEndpointAuthMethod: "client_secret_basic",
    scopes: ["idp:read"],
  });
  const service = provider("service", {
    grant: exchanging.grant,
    tokenUrl: serviceTokenUrl,
    tokenEndpointAuthMethod: "client_secret_basic",
    scopes: ["api:read"],
  });
  return {
    identity: { ...identity, scope: "user" as const },
    personal: { ...service, scope: "user" as const },
    shared: { ...service, scope: "app" as const },
  };
};
type Requirement = keyof ReturnType<typeof requirements>;

const clientsSeen: Array<string | undefined> = [];

const tokenEndpoints = HttpClient.make((request) =>
  Effect.sync(() => {
    clientsSeen.push(request.headers["authorization"]);
    return HttpClientResponse.fromWeb(
      request,
      Response.json({
        token_type: "Bearer",
        access_token: "issued_access",
        id_token: "issued_id",
        expires_in: 3600,
      }),
    );
  }),
);

const noApps = () => Effect.die(new Error("This host runs no app"));

export const setupHosted = Effect.gen(function* () {
  const context = yield* Layer.build(
    Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  );
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const auth = authOptions(
      {
        url: origin,
        oauthRedirectUri: Option.none(),
        resourceOrigins: singleResourceOrigin(origin),
        issuer: `${origin}/api/auth`,
      },
      [],
    );
    yield* migrateHostedSchemas({
      ...auth,
      plugins: [organizations(), ...auth.plugins],
      database: { db: yield* makeAuthDatabase, type: "postgres", transaction: true },
      secret: "s".repeat(48),
    });
    const now = new Date(yield* Clock.currentTimeMillis);
    yield* sql`insert into "organization" (id, name, slug, "createdAt")
      values (${organization}, 'Acme', 'acme', ${now})`;
    for (const { user, member, role } of Object.values(members)) {
      yield* sql`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        values (${user}, ${user}, ${`${user}@acme.example`}, true, ${now}, ${now})`;
      yield* sql`insert into member (id, "organizationId", "userId", role, "createdAt")
        values (${member}, ${organization}, ${user}, ${role}, ${now})`;
    }
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    const lifecycle = yield* hostedResourceLifecycle;
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("01".repeat(32)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({
        build: noApps,
        skills: noApps,
        inspect: noApps,
        index: noApps,
        query: noApps,
        mutate: noApps,
        webhook: noApps,
        workflow: noApps,
        call: noApps,
        checkAccount: noApps,
        migrate: noApps,
      }),
      oauth: {
        httpClient: tokenEndpoints,
        clientName: "Executor Test",
        urlPolicy: httpsOnlyUrlPolicy,
      },
      hooks: lifecycle.hooks,
    });
    yield* lifecycle.attach(executor);
    return { sql, db: storage.orm("4.0.21"), executor };
  }).pipe(Effect.provide(context));
});

type Hosted = Effect.Success<typeof setupHosted>;

const deploy = ({ sql, db }: Hosted, exchanging: Exchanging) =>
  Effect.gen(function* () {
    const tables = yield* sql<{ readonly tablename: string }>`
      select tablename from pg_tables where schemaname = 'public'
        and (tablename like 'executor\\_%' or tablename like 'hosted\\_%')`;
    yield* sql.unsafe(`truncate table ${tables.map((table) => table.tablename).join(", ")} cascade`)
      .unprepared;
    clientsSeen.length = 0;
    const declared = requirements(exchanging);
    const createdAt = new Date(yield* Clock.currentTimeMillis);
    for (const { provider: id, definition } of [declared.identity, declared.personal])
      yield* db.create("providers", { id, definition });
    yield* db.create("deployments", {
      id: version,
      code,
      owner,
      build: Schema.decodeSync(BuildId)("bld_obo"),
      requirements: { accounts: declared },
      createdAt,
      sourceCommit: null,
      fileCount: 1,
    });
    yield* db.create("apps", {
      id: app,
      code,
      repository: null,
      owner,
      name: "Bridge",
      activeDeployment: version,
      copiedFrom: null,
      createdAt,
      slug: Schema.decodeSync(AppSlug)("bridge"),
    });
    yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
      values (${app}, ${organization}, ${members.alice.user}, 'everyone')`;
  });

export const withHosted = <A, E, R>(
  hosted: Hosted,
  exchanging: Exchanging,
  scenario: (host: ReturnType<typeof hostOf>) => Effect.Effect<A, E, R>,
) =>
  deploy(hosted, exchanging).pipe(Effect.andThen(Effect.suspend(() => scenario(hostOf(hosted)))));

const hostOf = ({ sql, executor }: Hosted) => {
  const wakeups = { count: 0 };
  const as =
    (member: Member, credential: "session" | "bearer" = "session") =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(HostedExecutor, Effect.succeed(executor)),
        Effect.provideService(GroupDatabase, Effect.succeed(sql)),
        Effect.provideService(CurrentOrganization, {
          organization,
          owner,
          role: members[member].role,
          memberId: members[member].member,
        }),
        Effect.provideService(CurrentUserId, members[member].user),
        Effect.provideService(CurrentPolicy, fullAuthority),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(`${origin}/api/accounts`, {
              headers: credential === "bearer" ? { authorization: "Bearer exk_member" } : {},
            }),
          ),
        ),
        Effect.provideService(
          ScheduleWakeup,
          Effect.sync(() => {
            wakeups.count += 1;
          }),
        ),
      );
  const connect = (
    member: Member,
    requirement: Requirement,
    input: {
      readonly subjectAccount?: AccountId;
      readonly credential?: "session" | "bearer";
      readonly client?: OAuthClientId;
    } = {},
  ) =>
    Effect.gen(function* () {
      const connection = yield* connectAccount(owner, {
        app,
        requirement,
        scope: requirement === "shared" ? "app" : "user",
      });
      return yield* startOAuth(owner, {
        connection: connection.id,
        method: "oauth",
        client:
          input.client === undefined
            ? { clientId: "client", clientSecret: Redacted.make("client-secret") }
            : { id: input.client },
        ...(input.subjectAccount === undefined ? {} : { subjectAccount: input.subjectAccount }),
        ...(requirement === "identity"
          ? {}
          : { confirmedTokenEndpoint: HttpUrl.make(serviceTokenUrl) }),
      });
    }).pipe(as(member, input.credential));
  const setup = (
    member: Member,
    credential: "session" | "bearer" = "session",
    reconnect?: AccountId,
  ) =>
    oauthSetup(owner, {
      provider: Schema.decodeSync(ProviderId)("prv_service"),
      method: "oauth",
      redirectUri: HttpUrl.make(`${origin}/oauth/callback`),
      reconnect,
    }).pipe(as(member, credential));
  return {
    wakeups,
    clientsSeen,
    setup,
    registerClient: (
      member: Member,
      client: {
        readonly clientId: string;
        readonly clientSecret?: string;
        readonly audience?: "everyone" | "private";
      },
    ) =>
      Effect.gen(function* () {
        const registered = yield* registerOAuthClient({
          issuer: HttpUrl.make(serviceTokenUrl),
          clientId: client.clientId,
          ...(client.clientSecret === undefined
            ? {}
            : { clientSecret: Redacted.make(client.clientSecret) }),
          audience: { kind: client.audience ?? "everyone" },
        });
        return registered.client.id;
      }).pipe(as(member)),
    connect,
    connected: (member: Member, requirement: Requirement, subjectAccount?: AccountId) =>
      connect(member, requirement, subjectAccount === undefined ? {} : { subjectAccount }).pipe(
        Effect.flatMap((started) =>
          started.status === "completed"
            ? Effect.succeed(started.account.id)
            : Effect.die(new Error(`Expected a completed connection, got ${started.status}`)),
        ),
      ),
    removePersonalAccounts: (member: Member, accounts: ReadonlyArray<AccountId>) =>
      removePersonalAccounts(members[member].user, [
        { organization: { id: organization, role: "member" }, accounts },
      ]).pipe(as(member)),
    accounts: executor.accounts
      .list({ owner })
      .pipe(Effect.map((accounts) => accounts.map((account) => account.id))),
  };
};
