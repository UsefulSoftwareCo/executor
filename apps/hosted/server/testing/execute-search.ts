import {
  appsHostBackend,
  appsHostNativeApps,
  withAppsHost,
  type AppsHostOptions,
} from "@executor-js/apps-host/portable";
import {
  AccountId,
  AppId,
  OwnerId,
  StorageError,
  VersionId,
  makeExecutorStorage,
  type Executor,
} from "@executor-js/sdk/core";
import { ProviderError } from "apps/contracts";
import { HostToolNotFound } from "../../../../packages/apps/src/contracts/protocols/current.ts";
import { Context, Deferred, Effect, Fiber, Layer, Redacted, Schema, Scope, Tracer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpEffect, HttpServer, type HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import type { ResourceLifecycle } from "../../../../packages/sdk/src/contracts/executor.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import { makeDeclarationCache } from "../../../../packages/sdk/src/implementation/declarations.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  McpAccess,
  McpAuthentication,
  McpBackendExtension,
  type McpBackendExtender,
} from "../src/contracts/mcp.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { dispatchHostedMcp, makeHostedMcp } from "../src/implementation/mcp-http.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";
import { migrateToolCallLog } from "../src/implementation/tool-call-log-migration.ts";

const owner = OwnerId.make("organization:org_here");
const origin = "https://executor.example";
const appId = (index: number) => AppId.make(`app_${index}`);
const account = AccountId.make("acc_ada");
const definition = { name: "Any", auth: { key: { type: "secrets", label: "Key", fields: {} } } };
const findTool = {
  name: "find",
  description: "Find notes",
  inputSchema: { type: "object" },
};

export interface ToolKind {
  readonly readOnly?: boolean;
  readonly kindConfirmed?: boolean;
}

const needsLinkedAccount = (index: number) => index % 2 === 1;

export interface Connection {
  readonly apps: ReadonlyArray<number>;
  readonly accounts: "all" | "none";
  readonly tools?: ReadonlyArray<string>;
}

const access = (allowed: Connection | undefined) =>
  Schema.decodeUnknownSync(McpAccess)({
    userId: "ada",
    clientId: "client",
    access: { organization: "org_here", owner, role: "member" },
    grant: {
      id: "grant",
      target: { kind: "mcp", mode: "model", toolMode: "legacy" },
      policy:
        allowed === undefined
          ? { kind: "all" }
          : {
              kind: "tools",
              approval: "client",
              apps: allowed.apps.map((index) => ({
                app: appId(index),
                tools:
                  allowed.tools === undefined
                    ? { kind: "all" }
                    : { kind: "selected", names: allowed.tools },
                ...(allowed.accounts === "all" ? {} : { targets: [{ kind: "app" }] }),
              })),
            },
    },
  });

export interface UnlinkedApp {
  readonly name: string;
  readonly requirement: string;
  readonly listsTools: boolean;
}

export const executeSearchHost = (
  apps: number,
  unlinked: ReadonlyArray<UnlinkedApp> = [],
  kind: ToolKind = { readOnly: true },
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key, name text not null)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null,
      "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
    yield* sql`create table "mcpGrant" (id text primary key, "clientId" text, connection text)`;
    yield* sql`create table "mcpConnection" (id text primary key, name text)`;
    yield* sql`create table "oauthClient" ("clientId" text primary key, name text)`;
    yield* sql`create table apikey (id text primary key, name text)`;
    yield* migrateGroups;
    yield* migrateResourceAccess;
    yield* migrateOrganizationRemovals;
    yield* migrateAppAccountLinks;
    yield* migrateToolCallLog;
    yield* migratePersonalAccounts;
    yield* sql`insert into organization values ('org_here')`;
    yield* sql`insert into "user" values ('ada', 'Ada'), ('ben', 'Ben')`;
    yield* sql`insert into member values ('mem_ada', 'org_here', 'ada', 'member'),
      ('mem_ben', 'org_here', 'ben', 'member')`;
    yield* sql`insert into executor_providers (id, definition)
      values ('prv_any', ${JSON.stringify(definition)}::json)`;
    yield* sql`insert into executor_accounts
      (id, owner, provider, method, label, encrypted_credentials, created_at)
      values (${account}, ${owner}, 'prv_any', 'key', 'Ada', ''::bytea, now())`;
    yield* sql`insert into hosted_account_access
      (account_id, organization_id, kind, personal_user_id)
      values (${account}, 'org_here', 'personal', 'ada')`;
    const unlinkedAt = (index: number) => unlinked[index - apps];
    for (const index of Array.from({ length: apps + unlinked.length }).keys()) {
      const optional = unlinkedAt(index);
      const name = optional?.name ?? `notes ${index}`;
      const version = VersionId.make(`dpl_${index}`);
      const requirements = {
        accounts:
          optional !== undefined
            ? {
                [optional.requirement]: {
                  scope: "user",
                  provider: "prv_any",
                  definition,
                  cardinality: "many",
                },
              }
            : needsLinkedAccount(index)
              ? { mine: { scope: "user", provider: "prv_any", definition, cardinality: "one" } }
              : {},
      };
      yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values (${version}, ${`code_${index}`}, ${owner}, 'bld_any',
          ${JSON.stringify(requirements)}::json, now(), 1)`;
      yield* sql`insert into executor_apps (id, code, owner, name, slug, active_deployment, created_at)
        values (${appId(index)}, ${`code_${index}`}, ${owner}, ${name},
          ${name.replaceAll(" ", "-")}, ${version}, now())`;
      yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${appId(index)}, 'org_here', 'ben', 'everyone')`;
      if (optional === undefined && needsLinkedAccount(index))
        yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
          values (${appId(index)}, 'mine', 'ada', ${account}, 'ada')`;
    }

    const memory = makeDeclarationCache();
    const hostScope = yield* Scope.Scope;
    const started: Array<Fiber.Fiber<void>> = [];
    const service = {
      down: new Set<string>(),
      refusesSignIn: new Set<string>(),
      watched: appId(0) as string,
      asked: 0,
      answers: undefined as Deferred.Deferred<void> | undefined,
    };
    const sharedRead = { fails: false, afterwards: Effect.void as Effect.Effect<unknown, unknown> };
    const called: Array<string> = [];
    const withoutTools = new Set<string>(
      unlinked.flatMap(({ listsTools }, index) => (listsTools ? [] : [appId(apps + index)])),
    );
    const watched = (hooks: ResourceLifecycle): ResourceLifecycle => ({
      ...hooks,
      appsResolving: (owner, apps) =>
        Effect.suspend(() =>
          sharedRead.fails
            ? Effect.fail(new StorageError())
            : Effect.tap(hooks.appsResolving(owner, apps), Effect.orDie(sharedRead.afterwards)),
        ),
    });
    const askService = (app: string) =>
      Effect.gen(function* () {
        if (service.watched !== app) return;
        service.asked += 1;
        if (service.answers !== undefined) yield* Deferred.await(service.answers);
      });
    const buildSdk = Effect.gen(function* () {
      const lifecycle = yield* hostedResourceLifecycle;
      const executor: Executor = yield* createExecutor({
        database: storage,
        credentials: {
          encrypt: () => Effect.succeed(new Uint8Array()),
          decrypt: () => Effect.succeed(Redacted.make({})),
        },
        origin,
        git: memoryRepositories(),
        markdown: markdownRefusals,
        blobs: memoryBlobStore(),
        runtime: runtimeAdapter({
          inspect: ({ app }: { readonly app: string }) =>
            Effect.gen(function* () {
              yield* askService(app);
              if (service.refusesSignIn.has(app))
                return yield* new ProviderError({ reason: "unauthorized", status: 401 });
              return service.down.has(app)
                ? yield* new ProviderError({
                    reason: "unavailable",
                    status: 503,
                    phase: "discover",
                    upstream: { code: 503, message: "Down for maintenance" },
                  })
                : {
                    tools: withoutTools.has(app) ? [] : [{ ...findTool, ...kind }],
                    routers: [],
                  };
            }),
          call: ({ app }: { readonly app: string }) =>
            withoutTools.has(app)
              ? Effect.fail(new HostToolNotFound())
              : Effect.map(askService(app), () => {
                  called.push(app);
                  return "found";
                }),
        } as never),
        hooks: watched(lifecycle.hooks),
        cache: { memory },
        background: (work: Effect.Effect<void>) =>
          Effect.map(Effect.forkIn(work, hostScope), (fiber) => {
            started.push(fiber);
            return true;
          }),
      } as never);
      return yield* withAppsHost({
        startup: "request",
        sql,
        toolSearch: storage.toolSearch,
        markdown: markdownRefusals,
        start: () => Effect.die(new Error("A search started the app host")),
        appUrl: () => Effect.succeed(origin),
      } as unknown as AppsHostOptions)(executor);
    });
    const services = yield* Effect.context<
      Effect.Services<typeof buildSdk> | SqlClient.SqlClient
    >();
    const sdks = new WeakMap<Scope.Scope, Effect.Effect<Executor>>();
    const sdkOfScope = Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const known = sdks.get(scope);
      if (known !== undefined) return yield* known;
      const built = yield* Effect.cached(
        buildSdk.pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.provideContext(services),
          Effect.orDie,
        ),
      );
      sdks.set(scope, built);
      return yield* built;
    });
    const served = yield* sdkOfScope;
    const extension: McpBackendExtender = (backend, request) => {
      const extended = appsHostBackend(served, backend, {
        restrict: (hosted) => hosted,
        admit: (app) => request.admit(AppId.make(app)),
        unversioned: (app) => request.unversioned(AppId.make(app)),
        authorizeCall: (app, tool) => request.authorizeCall(AppId.make(app), tool),
        recordCall: request.recordCall,
        recordResume: request.recordResume,
        pins: (app) => request.pins(AppId.make(app)),
        listing: "backend",
        owner: request.owner,
        eventRelayUrl: () => origin,
        caller: Effect.succeed({
          user: { id: "ada" },
          organization: { id: "org_here" },
          role: "member",
        }),
      });
      return {
        ...backend,
        ...extended,
        nativeApps: appsHostNativeApps(Effect.succeed({ ...extended })),
      };
    };
    const hosted = Context.make(HostedExecutor, sdkOfScope as never).pipe(
      Context.add(GroupDatabase, Effect.succeed(sql)),
      Context.add(McpBackendExtension, extension),
    );

    const call = (
      name: "search" | "execute" | "describe" | "call",
      input: object,
      allowed?: Connection,
    ) =>
      Effect.gen(function* () {
        const caller = access(allowed);
        const handler = yield* makeHostedMcp(true).pipe(Effect.provide(HttpServer.layerServices));
        const spans: Array<Tracer.Span> = [];
        let session: string | undefined;
        const send = (body: object) =>
          Effect.gen(function* () {
            const answer = HttpEffect.toWebHandlerWith<
              never,
              HttpServerRequest.HttpServerRequest | Scope.Scope
            >(yield* Effect.context<never>())(
              dispatchHostedMcp(caller, { mode: "model" }, handler.http, true).pipe(
                Effect.provideContext(hosted),
                Effect.provideService(CurrentUserId, "ada"),
                Effect.provideService(McpAuthentication, {
                  origin,
                  authenticate: () => Effect.succeed(caller),
                } as never),
              ),
            );
            const response = yield* Effect.promise(() =>
              answer(
                new Request(`${origin}/mcp`, {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    "mcp-protocol-version": "2025-06-18",
                    ...(session === undefined ? {} : { "mcp-session-id": session }),
                  },
                  body: JSON.stringify({ jsonrpc: "2.0", ...body }),
                }),
              ),
            );
            session ??= response.headers.get("mcp-session-id") ?? undefined;
            const text = yield* Effect.promise(() => response.text());
            const last = text.startsWith("{")
              ? text
              : text
                  .split("\n")
                  .findLast((line) => line.startsWith("data:") && line.length > "data: ".length)
                  ?.slice("data:".length);
            return last === undefined ? undefined : JSON.parse(last).result;
          });
        yield* send({
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "0" },
          },
        });
        yield* send({ method: "notifications/initialized", params: {} });
        const result = yield* send({
          id: 2,
          method: "tools/call",
          params: { name, arguments: input },
        }).pipe(
          Effect.withTracer(
            Tracer.make({
              span: (options) => {
                const span = new Tracer.NativeSpan(options);
                if (options.kind === "client") spans.push(span);
                return span;
              },
            }),
          ),
        );
        return {
          result,
          statements: spans.map((span) => String(span.attributes.get("db.query.text"))),
        };
      });
    const unshare = (index: number) =>
      sql`update hosted_app_access set audience = 'private' where id = ${appId(index)}`;
    const signInAgain = served.managedAccounts.replaceCredentials({
      account,
      owner,
      fields: Redacted.make({}),
    });
    const turn = Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
    const whileTheServiceIsSlow = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const { asked } = service;
        const answers = yield* Deferred.make<void>();
        service.answers = answers;
        const running = yield* Effect.forkChild(work);
        while (running.pollUnsafe() === undefined && service.asked === asked) yield* turn;
        return {
          asks: service.asked > asked,
          answer: Fiber.join(running),
          serviceAnswers: Effect.suspend(() => {
            service.answers = undefined;
            return Deferred.succeed(answers, undefined);
          }),
        };
      });
    const backgroundEnds = Effect.suspend(() =>
      Effect.forEach(started.splice(0), (fiber) => Fiber.await(fiber), { discard: true }),
    );
    return {
      call,
      called,
      sharedRead,
      unshare,
      signInAgain,
      service,
      whileTheServiceIsSlow,
      backgroundEnds,
    };
  });

export const executeSearchDatabase = Layer.mergeAll(
  pgliteLayer(),
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto,
);
