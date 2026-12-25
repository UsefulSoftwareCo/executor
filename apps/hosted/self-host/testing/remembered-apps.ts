import { PGlite } from "@electric-sql/pglite";
import { PgliteClient } from "@effect/sql-pglite";
import { withAppsHost, type AppsHost } from "@executor-js/apps-host/portable";
import { migrateAppsHost } from "@executor-js/apps-host/storage-migrations";
import {
  CallStateCache,
  type CallState,
  ConcurrentStatements,
  HostedExecutor,
  McpAccess,
  McpAuthentication,
  McpUnauthorized,
  SlugHintCache,
  type SlugHint,
  StatementBatch,
  authenticatedMcp,
  dispatchHostedMcp,
  makeHostedMcp,
  mcpSessionKey,
  rememberedMcp,
  singleResourceOrigin,
} from "@executor-js/hosted-server";
import { CurrentUserId } from "@executor-js/hosted-server/auth";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { hostedResourceLifecycle } from "@executor-js/hosted-server/resource-lifecycle";
import {
  AppId,
  OwnerId,
  ProviderId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type AccountId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { ConfigProvider, Effect, Layer, Redacted, Schema, Stream, Tracer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpEffect, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { appRuntime } from "../../../../packages/sdk/src/implementation/app-runtime.ts";
import { McpBackendExtension } from "../../server/src/contracts/mcp.ts";
import { selfHostMcpExtension } from "../src/implementation/apps-host.ts";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";
import { selfHostMcp } from "../src/mcp.ts";

const origin = "http://localhost:4400";
const protocol = "2025-06-18";
const organization = "org_here";
const owner = OwnerId.make(`organization:${organization}`);
const creator = "ada";
const caller = "ben";
const group = "grp_desk";
const provider = ProviderId.make("prv_desk");
const desk = {
  name: "Desk",
  auth: { key: { type: "secrets", label: "Key", fields: { type: "object", properties: {} } } },
};
const tools = [
  { name: "find", readOnly: true },
  { name: "write", readOnly: false },
];
const crypto = Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto);
const settings = ConfigProvider.layer(
  ConfigProvider.fromEnv({
    env: {
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: "a-secret-only-this-test-uses-0123456789",
      EXECUTOR_APPS_PLATFORM: "true",
    },
  }),
);

export type Policy = McpAccess["grant"]["policy"];
export const everything: Policy = { kind: "all" };

export type AppReads = (parameters: ReadonlyArray<unknown>, inCallBatch: boolean) => boolean;

export type Way = "call" | "execute";
const requestOf = (by: Way, paths: ReadonlyArray<string>) =>
  by === "call"
    ? {
        name: "call",
        arguments: { calls: paths.map((path) => ({ path: `tools.${path}`, input: {} })) },
      }
    : {
        name: "execute",
        arguments: {
          code: `const found = [];\n${paths.map((path) => `found.push(await tools.${path}({}));`).join("\n")}\nreturn found;`,
        },
      };

const answerOf = (text: string) => {
  const line = text.startsWith("{")
    ? text
    : (text
        .split("\n")
        .filter((part) => part.startsWith("data:"))
        .map((part) => part.slice(5).trim())
        .findLast((part) => part !== "") ?? "{}");
  const { result, error } = JSON.parse(line) as { result?: unknown; error?: unknown };
  return JSON.stringify(result ?? error ?? null)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, "<id>")
    .replace(/[0-9a-f]{32}|call_[0-9a-z]{14}/gu, "<reference>")
    .replace(/durationMs(\\*)":\d+/gu, 'durationMs$1":0');
};

const world = Effect.gen(function* () {
  const pg = yield* Effect.acquireRelease(
    Effect.sync(() => new PGlite()),
    (live) => Effect.promise(() => live.close()),
  );
  const seen = {
    statements: [] as Array<string>,
    catalogs: 0,
    hints: [] as Array<unknown>,
    signIns: [] as Array<unknown>,
    pins: [] as Array<ReadonlyArray<string> | undefined>,
  };
  const failing: { reads: AppReads } = { reads: () => false };
  const callBatch: { open: boolean; closed: (() => Promise<unknown>) | undefined } = {
    open: false,
    closed: undefined,
  };
  const query = pg.query.bind(pg);
  pg.query = (async (statement: string, ...rest: ReadonlyArray<never>) => {
    if (/^(?:begin|commit|rollback)/iu.test(statement)) {
      callBatch.open = /^begin/iu.test(statement);
      const answered = await query(statement, ...rest);
      if (!callBatch.open) {
        const closed = callBatch.closed;
        callBatch.closed = undefined;
        await closed?.();
      }
      return answered;
    }
    seen.statements.push(statement);
    return /executor_apps|hosted_app_access/u.test(statement) &&
      failing.reads(rest[0] ?? [], callBatch.open)
      ? query("select 1 / 0")
      : query(statement, ...rest);
  }) as typeof pg.query;
  const services = yield* Layer.build(
    selfHostDatabaseSchema.pipe(
      Layer.provideMerge(PgliteClient.layer({ liveClient: pg })),
      Layer.provide(settings),
    ),
  );
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(services), Effect.provide(settings));
  const sql = yield* run(SqlClient.SqlClient);
  yield* run(migrateAppsHost);
  yield* sql`insert into organization (id, name, slug, "createdAt")
    values (${organization}, 'Here', 'here', now())`;
  yield* sql`insert into hosted_groups (id, organization_id, name)
    values (${group}, ${organization}, 'Desk')`;
  const joinGroup = (person: string) =>
    sql`insert into hosted_group_members (group_id, member_id) values (${group}, ${`mem_${person}`})`;
  const join = (person: string) =>
    Effect.andThen(
      sql`insert into member (id, "organizationId", "userId", role, "createdAt")
        values (${`mem_${person}`}, ${organization}, ${person}, 'member', now())`,
      joinGroup(person),
    );
  for (const person of [creator, caller]) {
    yield* sql`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      values (${person}, ${person}, ${`${person}@example.com`}, true, now(), now())`;
    yield* join(person);
  }
  yield* sql`insert into executor_providers (id, definition)
    values (${provider}, ${JSON.stringify(desk)}::json)`;

  const ran: Array<string> = [];
  const bodies = new Map<string, Effect.Effect<void>>();
  const runtime = yield* appRuntime({
    name: "runtime.stand-in",
    loadBuild: () => Effect.die("The stand-in runtime keeps no builds"),
    build: () => Effect.die("The stand-in runtime builds nothing"),
    asset: () => Effect.succeed(undefined),
    changes: () => Stream.empty,
    invoke: ({ app, command }) =>
      Effect.gen(function* () {
        if (command.operation === "inspect")
          return {
            ok: true,
            value: {
              tools: tools.map((tool) => ({
                ...tool,
                description: `${tool.name} a note`,
                ...("detail" in command ? {} : { inputSchema: { type: "object" } }),
              })),
              routers: [],
            },
          };
        if (command.operation !== "call")
          return { ok: false, error: { _tag: "HostRequestInvalid" } };
        const exists = tools.some((tool) => tool.name === command.tool);
        if (exists) ran.push(`${app}.${command.tool}`);
        yield* bodies.get(command.tool) ?? Effect.void;
        return exists
          ? { ok: true, value: { app, tool: command.tool } }
          : { ok: false, error: { _tag: "HostToolNotFound" } };
      }),
  });
  const storage = yield* run(makeExecutorStorage({ provider: "postgresql" }));
  const lifecycle = yield* run(hostedResourceLifecycle);
  const today = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime),
    hooks: lifecycle.hooks,
  } as never).pipe(Effect.provide(crypto));
  const host = {
    fetchFor:
      (app: string, _caller: unknown, source?: Parameters<AppsHost["fetchFor"]>[2]) =>
      (_url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        if (headers.get("mcp-method") === "tools/call") {
          ran.push(`${app}.${headers.get("mcp-name")}`);
          seen.pins.push(source?.pins?.accounts);
        }
        return Promise.resolve(
          Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: { resultType: "complete", structuredContent: { app }, content: [] },
          }),
        );
      },
  } as unknown as AppsHost;
  const executor = yield* withAppsHost({
    startup: "request",
    markdown: markdownRefusals,
    start: () => Effect.succeed(host),
    sql,
    toolSearch: storage.toolSearch,
    appUrl: () => Effect.succeed(origin),
    identity: () => ({ user: { id: "executor" }, organization: { id: organization } }),
  })(today);

  const policies = new Map<string, Policy>();
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      if (options.name === "mcp.catalog") seen.catalogs += 1;
      const attribute = span.attribute.bind(span);
      span.attribute = (key, value) => {
        if (key === "executor.mcp.slug_hint") seen.hints.push(value);
        if (key === "executor.mcp.access_hint") seen.signIns.push(value);
        attribute(key, value);
      };
      return span;
    },
  });
  const mcp = yield* selfHostMcp.pipe(
    Effect.provide(HttpServer.layerServices),
    Effect.provide(settings),
    Effect.provide(crypto),
    Effect.withTracer(tracer),
  );
  const cloudSession = Effect.gen(function* () {
    const handler = yield* makeHostedMcp(true);
    const calls = new Map<string, CallState>();
    const slugs = new Map<string, SlugHint>();
    let signedIn: McpAccess | undefined;
    const remember = (access: McpAccess) =>
      Effect.sync(() => {
        signedIn = access;
      });
    const serve = (access: McpAccess, address: Parameters<typeof dispatchHostedMcp>[1]) =>
      dispatchHostedMcp(access, address, handler.http, true).pipe(
        Effect.provideService(ConcurrentStatements, { group: (effect) => effect }),
        Effect.provideService(StatementBatch, (leaves, { outside }) =>
          PgliteClient.pipelined(leaves, { outside, begin: "ISOLATION LEVEL REPEATABLE READ" }),
        ),
        Effect.provideService(CallStateCache, calls),
        Effect.provideService(SlugHintCache, slugs),
      );
    const sequential = authenticatedMcp((access, address) =>
      serve(access, address).pipe(Effect.tap(() => remember(access))),
    );
    return Effect.suspend(() => {
      const access = signedIn;
      return access === undefined
        ? sequential
        : rememberedMcp(
            {
              access,
              binds: (fresh) => mcpSessionKey(fresh) === mcpSessionKey(access),
              remember,
              forget: Effect.sync(() => {
                signedIn = undefined;
              }),
            },
            serve,
            sequential,
          );
    }).pipe(Effect.withSpan("mcp.session.request"));
  }).pipe(
    Effect.provide(HttpServer.layerServices),
    Effect.provide(settings),
    Effect.provide(crypto),
    Effect.withTracer(tracer),
  );
  const cloudSessions = new Map<string, Effect.Success<typeof cloudSession>>();
  const revoked = new Set<string>();
  const accessOf = (client: string) =>
    Schema.decodeUnknownEffect(McpAccess)({
      userId: caller,
      clientId: client,
      access: { organization, owner, role: "member" },
      grant: {
        id: "grant",
        policy: policies.get(client) ?? everything,
        target: { kind: "mcp", mode: "model" },
      },
    }).pipe(Effect.orDie);
  const send = (client: string, body: object, session?: string) =>
    Effect.gen(function* () {
      const answered = { session: "", text: "", status: 0 };
      yield* HttpEffect.toHandled(cloudSessions.get(client) ?? mcp.http, (_request, response) =>
        Effect.gen(function* () {
          const web = HttpServerResponse.toWeb(response, {
            context: yield* Effect.context<never>(),
          });
          answered.status = web.status;
          answered.session = web.headers.get("mcp-session-id") ?? "";
          answered.text = yield* Effect.promise(() => web.text());
        }),
      ).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(`${origin}/mcp`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${client}`,
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": protocol,
                ...(session === undefined ? {} : { "mcp-session-id": session }),
              },
              body: JSON.stringify({ jsonrpc: "2.0", ...body }),
            }),
          ),
        ),
      );
      return answered;
    }).pipe(
      Effect.scoped,
      Effect.provideService(McpAuthentication, {
        origin,
        issuer: origin,
        resourceOrigins: singleResourceOrigin(origin),
        authenticate: (headers) => {
          const client = headers.get("authorization")?.slice("Bearer ".length);
          return client === undefined || revoked.has(client)
            ? Effect.fail(new McpUnauthorized())
            : accessOf(client);
        },
        browserGrant: () => Effect.die("unexpected browser grant"),
        describe: () => Effect.die("unexpected describe"),
      }),
      Effect.provideService(HostedExecutor, Effect.succeed(executor)),
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(McpBackendExtension, selfHostMcpExtension(sql, origin)),
      Effect.provide(crypto),
      Effect.withTracer(tracer),
    );
  const sessions = new Map<string, string>();
  const ask = (client: string, by: Way, paths: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (!sessions.has(client)) {
        const opened = yield* send(client, {
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: protocol,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        });
        sessions.set(client, opened.session);
      }
      const before = {
        statements: seen.statements.length,
        catalogs: seen.catalogs,
        hints: seen.hints.length,
        signIns: seen.signIns.length,
        pins: seen.pins.length,
        ran: ran.length,
      };
      const { text, status } = yield* send(
        client,
        { id: 1, method: "tools/call", params: requestOf(by, paths) },
        sessions.get(client),
      );
      return {
        status,
        answer: answerOf(text),
        ran: ran.slice(before.ran),
        statements: seen.statements.slice(before.statements),
        catalogs: seen.catalogs - before.catalogs,
        hints: seen.hints.slice(before.hints),
        signIns: seen.signIns.slice(before.signIns),
        pins: seen.pins.slice(before.pins),
      };
    });
  const serveNew = (app: AppId) =>
    Effect.gen(function* () {
      const deployment = `dpl_new_${app}`;
      yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, mcp_path, tools, skills, listed_at, refreshed_at)
        values (${deployment}, ${app}, ${owner}, ${`bld_${app}`},
          '{"accounts":[],"settings":[],"publicPaths":[]}'::jsonb, '/mcp',
          ${JSON.stringify(tools.map((tool) => ({ ...tool, description: "", inputSchema: { type: "object" } })))}::jsonb,
          '[]'::jsonb, now(), now()) on conflict do nothing`;
      yield* sql`insert into apps_host_active (app, deployment) values (${app}, ${deployment})
        on conflict do nothing`;
    });
  let clients = 0;
  let apps = 0;
  const newClient = (policy: Policy = everything) => {
    const client = `client-${++clients}`;
    policies.set(client, policy);
    return client;
  };

  return {
    newClient,
    newCloudClient: (policy?: Policy) =>
      Effect.gen(function* () {
        const client = newClient(policy);
        cloudSessions.set(client, yield* cloudSession);
        return client;
      }),
    revoke: (client: string) => revoked.add(client),
    regrant: (client: string, policy: Policy) => policies.set(client, policy),
    ask: (client: string, by: Way, ...paths: ReadonlyArray<string>) => ask(client, by, paths),
    askFresh: (client: string, by: Way, ...paths: ReadonlyArray<string>) =>
      ask(newClient(policies.get(client)), by, paths),
    addApp: (
      slug: string,
      options: { readonly newFormat?: boolean; readonly account?: boolean } = {},
    ) =>
      Effect.gen(function* () {
        const id = AppId.make(`app_${++apps}`);
        const version = `dpl_${id}`;
        yield* sql`insert into executor_apps (id, code, owner, name, slug, created_at)
          values (${id}, ${`code_${id}`}, ${owner}, ${slug}, ${slug}, now())`;
        yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
          values (${id}, ${organization}, ${creator}, 'everyone')`;
        if (options.newFormat === true) {
          yield* serveNew(id);
          return id;
        }
        const accounts =
          options.account === true
            ? { service: { scope: "user", provider, definition: desk, cardinality: "one" } }
            : {};
        yield* sql`insert into executor_deployments
          (id, code, owner, build, requirements, created_at, file_count)
          values (${version}, ${`code_${id}`}, ${owner}, ${`bld_${id}`},
            ${JSON.stringify({ accounts })}::json, now(), 1)`;
        yield* sql`update executor_apps set active_deployment = ${version} where id = ${id}`;
        return id;
      }).pipe(Effect.orDie),
    link: (app: AppId) =>
      Effect.gen(function* () {
        const account = yield* executor.managedAccounts.add({
          owner,
          provider,
          method: "key",
          fields: Redacted.make({}),
        } as never);
        yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
          values (${app}, 'service', ${caller}, ${account.id}, ${caller})`;
        return account.id as AccountId;
      }).pipe(Effect.provideService(CurrentUserId, caller), Effect.orDie),
    rename: (app: AppId, slug: string) =>
      sql`update executor_apps set slug = ${slug}, name = ${slug} where id = ${app}`.pipe(
        Effect.orDie,
      ),
    reformat: (app: AppId) =>
      Effect.gen(function* () {
        yield* sql`update executor_apps set active_deployment = null where id = ${app}`;
        yield* serveNew(app);
      }).pipe(Effect.orDie),
    reformatAfterItsRead: <A, E, R>(app: AppId, work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        yield* serveNew(app).pipe(Effect.orDie);
        callBatch.closed = () =>
          query("update executor_apps set active_deployment = null where id = $1", [app]);
        return yield* work;
      }),
    share: (app: AppId, audience: "everyone" | "private") =>
      sql`update hosted_app_access set audience = ${audience} where id = ${app}`.pipe(Effect.orDie),
    shareWithGroup: (app: AppId) =>
      Effect.gen(function* () {
        yield* sql`insert into hosted_app_groups (organization_id, app_id, group_id)
          values (${organization}, ${app}, ${group})`;
        yield* sql`update hosted_app_access set audience = 'groups' where id = ${app}`;
      }).pipe(Effect.orDie),
    joinGroup: joinGroup(caller).pipe(Effect.orDie),
    leaveGroup: sql`delete from hosted_group_members where member_id = ${`mem_${caller}`}`.pipe(
      Effect.orDie,
    ),
    joinOrganization: join(caller).pipe(Effect.orDie),
    leaveOrganization: sql`delete from member where id = ${`mem_${caller}`}`.pipe(Effect.orDie),
    remove: (app: AppId) =>
      Effect.gen(function* () {
        yield* sql`delete from hosted_app_access where id = ${app}`;
        yield* sql`delete from apps_host_active where app = ${app}`;
        yield* sql`delete from executor_apps where id = ${app}`;
      }).pipe(Effect.orDie),
    whileAppsFail: <A, E, R>(work: Effect.Effect<A, E, R>, reads: AppReads = () => true) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          failing.reads = reads;
        }),
        () => work,
        () =>
          Effect.sync(() => {
            failing.reads = () => false;
          }),
      ),
    whileToolsDo: <A, E, R>(
      does: Readonly<Record<string, Effect.Effect<void>>>,
      work: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          for (const [tool, body] of Object.entries(does)) bodies.set(tool, body);
        }),
        () => work,
        () => Effect.sync(() => bodies.clear()),
      ),
    clear: Effect.gen(function* () {
      yield* sql`delete from hosted_app_account_links`;
      yield* sql`delete from hosted_app_access`;
      yield* sql`delete from apps_host_active`;
      yield* sql`delete from executor_apps`;
    }).pipe(Effect.orDie),
  };
});

export const rememberedApps = world.pipe(Effect.provide(crypto));
