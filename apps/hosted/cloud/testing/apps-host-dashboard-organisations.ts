import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { organization } from "better-auth/plugins";
import { Effect, Exit, Layer, Redacted, Result, Scope, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { authOptions, HostedExecutor } from "@executor-js/hosted-server";
import { SessionAuthentication } from "@executor-js/hosted-server/auth";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { hostedAppsHostAccountRules } from "@executor-js/hosted-server/apps-host-accounts";
import { migrateHostedSchemas } from "@executor-js/hosted-server/migrations";
import { makeAuthDatabase } from "@executor-js/mcp-auth/node-database";
import { migrateAppsHost } from "@executor-js/apps-host/storage-migrations";
import {
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type OwnerId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRegistry, memoryRepositories } from "@executor-js/sdk/testing";
import { pgliteLayer } from "fumadb-effect/pglite";
import { appRuntime } from "../../../../packages/sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { makeNewFormatAccounts } from "../../../../packages/apps-host/src/node/accounts.ts";
import type { Doorbell } from "../../../../packages/apps-host/src/node/account-events.ts";
import { accountCapabilityParts } from "../../../../packages/apps-host/src/node/account-capabilities.ts";
import { makeAccountLink } from "../../../../packages/apps-host/src/node/account-link.ts";
import { AppsHostAccountPages } from "../../../../packages/apps-host/src/node/executor.ts";
import { pagesPrefix, pagesRoutes } from "../../../../packages/apps-host/src/node/pages.ts";
import type { PagesAccess } from "../../../../packages/apps-host/src/contracts/pages-access.ts";
import { cloudAppsHostDashboardRoute } from "../src/infrastructure/cloud-apps-accounts.ts";

const origin = "https://executor.test";

const provider = {
  name: "Ledger",
  auth: {
    key: {
      type: "secrets",
      label: "API key",
      fields: {
        type: "object",
        properties: { api_key: { type: "string" } },
        required: ["api_key"],
      },
    },
  },
} as const;

const description = {
  contractVersion: 1,
  appsVersion: "2.0.0",
  effectVersion: "4.1.4",
  mcp: null,
  accounts: [{ name: "ledger", owner: "user", provider }],
  settings: [
    {
      name: "ZONE",
      kind: "text",
      label: null,
      description: null,
      default: null,
      checked: false,
    },
  ],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
};

const transport = {
  name: "runtime.stub",
  loadBuild: () => Effect.die(new Error("The stub runtime keeps no builds")),
  build: () => Effect.die(new Error("The stub runtime builds nothing")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs nothing")),
};

const doorbell: Doorbell = {
  ring: () => Effect.void,
  connect: () => Effect.void,
  background: () => Effect.void,
};

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const db = yield* makeAuthDatabase;
  const base = authOptions(
    {
      url: origin,
      oauthRedirectUri: undefined as never,
      resourceOrigins: { api: [origin], mcp: [origin] } as never,
      issuer: `${origin}/api/auth`,
    },
    [],
  );
  yield* migrateHostedSchemas({
    ...base,
    plugins: [organization(), ...base.plugins],
    database: { db, type: "postgres", transaction: true },
    secret: "s".repeat(40),
  } as never);
  yield* migrateAppsHost;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  const links = yield* makeNewFormatAccounts({
    sql,
    doorbell,
    subject: Effect.succeed("unused"),
    authorize: () => Effect.void,
  });
  const runtime = yield* appRuntime(transport as never);
  const executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime as never),
    registry: memoryRegistry(),
    hooks: {
      userLinks: () => Effect.succeed([]),
      appLinks: () => Effect.succeed([]),
      sourceActorLost: () => Effect.void,
      appResolving: () => Effect.succeed(new Set()),
      appsResolving: (_owner: unknown, apps: ReadonlyArray<unknown>) =>
        Effect.succeed(apps.map(() => Result.succeed(new Set()))),
      removalResolving: () => Effect.succeed(new Set()),
      accountsResolving: () => Effect.succeed(new Set()),
      connectionCompleting: () => Effect.void,
      appCreated: () => Effect.void,
      appRemoving: () => Effect.void,
      appAccountConnected: () => Effect.void,
      accountCreated: () => Effect.void,
      accountRemoving: () => Effect.void,
      newFormatAccounts: links,
    },
  } as never);
  const encryptionKey = Redacted.make("1".repeat(64));
  const parts = accountCapabilityParts({
    sql,
    executor,
    encryptionKey,
    accountsUrl: () => Effect.succeed(""),
    members: hostedAppsHostAccountRules(sql).members,
    mayUse: hostedAppsHostAccountRules(sql).mayUse,
  });

  const seed = (label: "a" | "b", zone: string) =>
    Effect.gen(function* () {
      const organizationId = `org_${label}`;
      const userId = `user_${label}`;
      yield* sql`insert into "user" (id, name, email, "emailVerified")
        values (${userId}, ${`Member ${label}`}, ${`${label}@executor.test`}, true)`;
      yield* sql`insert into organization (id, name, slug, "createdAt")
        values (${organizationId}, ${`Organisation ${label}`}, ${`organisation-${label}`}, now())`;
      yield* sql`insert into member (id, "organizationId", "userId", role, "createdAt")
        values (${`member_${label}`}, ${organizationId}, ${userId}, 'owner', now())`;
      const owner = `organization:${organizationId}` as OwnerId;
      const app = yield* executor.apps.create({
        owner,
        name: `Ledger ${label}`,
        files: [
          { path: "index.ts", content: "export default {}" },
          {
            path: "package.json",
            content: JSON.stringify({ type: "module", dependencies: { apps: "2.0.0" } }),
          },
        ],
      } as never);
      yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${app.id}, ${organizationId}, ${userId}, 'everyone')`;
      const deployment = `dpl_${label}`;
      yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, tools, skills, status)
        values (${deployment}, ${app.id}, ${owner}, ${`bld_${label}`},
          ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'active')`;
      yield* sql`insert into apps_host_active (app, deployment) values (${app.id}, ${deployment})`;
      yield* parts.settings.set(app.id, "ZONE", zone, userId);
      return { app: app.id, userId, zone };
    });
  const a = yield* seed("a", "zone-alpha");
  const b = yield* seed("b", "zone-bravo");

  const builds: Array<Scope.Scope> = [];
  const requestScopes: Array<Scope.Scope> = [];
  const settingsChanged: Array<string> = [];
  const accountLink = makeAccountLink({
    sql,
    executor,
    appUrl: () => Effect.succeed(origin),
    startConnection: () => Effect.die(new Error("not started here")),
    mayManage: () => Effect.succeed(false),
    connectionToken: () => Effect.succeed(false),
  } as never);
  const executorMemo = yield* makeExecutionMemo(
    Effect.gen(function* () {
      builds.push(yield* Effect.scope);
      return {
        ...executor,
        [AppsHostAccountPages]: (access: PagesAccess) =>
          pagesRoutes({
            sql,
            ...parts,
            links,
            host: Effect.succeed({ events: () => Effect.void }),
            accountLink,
            endMemberLinks: () => Effect.succeed(0),
            settingsChanged: (app: string) => Effect.sync(() => void settingsChanged.push(app)),
            access,
          } as never),
      };
    }),
  );
  const users: Record<string, string> = { a: a.userId, b: b.userId };
  const services = Layer.mergeAll(
    Layer.succeed(HostedExecutor, executorMemo as unknown as HostedExecutor["Service"]),
    Layer.succeed(GroupDatabase, Effect.succeed(sql) as unknown as GroupDatabase["Service"]),
    Layer.succeed(SessionAuthentication, {
      origin,
      current: (headers: Headers) =>
        Effect.succeed(
          users[headers.get("x-test-user") ?? ""] === undefined
            ? null
            : { userId: users[headers.get("x-test-user") ?? ""], name: "member" },
        ),
    } as unknown as SessionAuthentication["Service"]),
  );

  const layerScope = yield* Scope.make();
  const handler = yield* HttpRouter.toHttpEffect(
    cloudAppsHostDashboardRoute.pipe(Layer.provide(services)),
  ).pipe(Scope.provide(layerScope));

  const request = (who: "a" | "b", method: "GET" | "PUT", path: string, payload?: unknown) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      requestScopes.push(scope);
      const before = builds.length;
      const response = yield* handler.pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(`${origin}${pagesPrefix}/${path}`, {
              method,
              headers: {
                "x-test-user": who,
                origin,
                "content-type": "application/json",
              },
              ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
            }),
          ),
        ),
      );
      const text = yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
      yield* Scope.close(scope, Exit.void);
      return {
        status: response.status,
        holdsA: text.includes(a.zone) || text.includes(a.app),
        holdsB: text.includes(b.zone) || text.includes(b.app),
        builtExecutor: builds.length > before,
        ownScope: builds.length > before && builds[builds.length - 1] === scope,
      };
    });
  const zoneOf = (app: string) =>
    Effect.map(
      parts.settings.read(app),
      (read) => /"ZONE":"([^"]*)"/u.exec(JSON.stringify(read))?.[1] ?? null,
    );

  const steps = {
    aReadsOwnSettings: yield* request("a", "GET", `${a.app}/settings`),
    bReadsOwnSettings: yield* request("b", "GET", `${b.app}/settings`),
    bReadsOwnAccounts: yield* request("b", "GET", `${b.app}/accounts`),
    bReadsASettings: yield* request("b", "GET", `${a.app}/settings`),
    bWritesOwnSetting: yield* request("b", "PUT", `${b.app}/settings/ZONE`, {
      value: "zone-bravo-2",
    }),
    aReadsOwnSettingsAgain: yield* request("a", "GET", `${a.app}/settings`),
    bWritesASetting: yield* request("b", "PUT", `${a.app}/settings/ZONE`, {
      value: "zone-bravo-forged",
    }),
  };
  const stored = { a: yield* zoneOf(a.app), b: yield* zoneOf(b.app) };
  yield* Scope.close(layerScope, Exit.void);
  return {
    steps,
    stored,
    settingsChanged: settingsChanged.map((app) =>
      app === a.app ? "a" : app === b.app ? "b" : app,
    ),
    executorBuilds: builds.length,
    executorBuildsInARequestScope: builds.filter((scope) => requestScopes.includes(scope)).length,
  };
}).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(pgliteLayer(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
  ),
);

console.log(JSON.stringify(await Effect.runPromise(program as never)));
