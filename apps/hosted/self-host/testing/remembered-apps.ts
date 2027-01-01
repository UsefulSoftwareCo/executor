import { PgliteClient } from "@effect/sql-pglite";
import { emptyPglite } from "@executor-js/lab";
import {
  makeNewFormatAccounts,
  withAppsHost,
  type AppsHost,
} from "@executor-js/apps-host/portable";
import { migrateAppsHost } from "@executor-js/apps-host/storage-migrations";
import {
  CallStateCache,
  type CallState,
  ConcurrentStatements,
  HostedBackground,
  HostedExecutor,
  McpAccess,
  McpAuthentication,
  McpUnauthorized,
  SharedCallReads,
  type SharedReads,
  SlugHintCache,
  type SlugHint,
  StatementBatch,
  authenticatedMcp,
  callLine,
  dispatchHostedMcp,
  makeHostedMcp,
  makeSharedReads,
  mcpBearerAccess,
  mcpSessionKey,
  rememberedMcp,
  singleResourceOrigin,
} from "@executor-js/hosted-server";
import { CurrentUserId } from "@executor-js/hosted-server/auth";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { hostedAppsHostAccountRules } from "@executor-js/hosted-server/apps-host-accounts";
import { hostedResourceLifecycle } from "@executor-js/hosted-server/resource-lifecycle";
import {
  approvalAfterAnswer,
  AppId,
  OwnerId,
  PrefetchHost,
  ProviderId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type AccountId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import {
  ConfigProvider,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Redacted,
  Schema,
  Scope,
  Stream,
  Tracer,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import {
  HttpClient,
  HttpClientResponse,
  HttpEffect,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { SqlClient } from "effect/sql";
import { accountCapabilitiesFetch } from "../../../../packages/apps-host/src/node/account-capabilities.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { appRuntime } from "../../../../packages/sdk/src/implementation/app-runtime.ts";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { database } from "../../../../packages/sdk/src/implementation/database.ts";
import { McpBackendExtension } from "../../server/src/contracts/mcp.ts";
import { hashApiKey } from "../../server/src/implementation/api-key-tokens.ts";
import { selfHostMcpExtension } from "../src/implementation/apps-host.ts";
import { selfHostDatabaseSchema } from "../src/implementation/database-schema.ts";
import { selfHostMcp } from "../src/mcp.ts";

const origin = "http://localhost:4400";
const protocol = "2025-06-18";
export const cloudConnections = 4;
const organization = "org_here";
const owner = OwnerId.make(`organization:${organization}`);
const creator = "ada";
const caller = "ben";
const group = "grp_desk";
const provider = ProviderId.make("prv_desk");
const desk = {
  name: "Desk",
  auth: {
    key: {
      type: "secrets",
      label: "Key",
      fields: { type: "object", properties: { key: { type: "string" } } },
    },
  },
};
const newFormatAccounts = [
  { name: "service", owner: "user", many: true, provider: desk },
  { name: "team", owner: "app", provider: desk },
];
const mailProvider = ProviderId.make("prv_mail");
const tokens = {
  type: "object",
  properties: { access_token: { type: "string" } },
  required: ["access_token"],
};
const mailServer = "https://mail.example.com";
const mail = {
  name: "Mail",
  auth: { oauth: { type: "oauth2", discover: mailServer, response: tokens } },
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
export type Question = "input" | "approval";
const question = {
  mode: "form",
  message: "Go on?",
  requestedSchema: { type: "object", properties: {} },
};
export type Slots = Readonly<
  Record<string, { readonly scope: "user" | "app"; readonly cardinality: "one" | "many" }>
>;
export type Accounts = Readonly<Record<string, ReadonlyArray<string>>>;
export interface UsedAccounts {
  readonly app: Accounts;
  readonly user: Accounts;
}
export interface Round {
  readonly app: string;
  readonly tool: string;
  readonly answered: boolean;
  readonly answers?: unknown;
  readonly service: string;
  readonly team: string;
}
const oneAccount: Slots = { service: { scope: "user", cardinality: "one" } };
const idsOf = (scope: Readonly<Record<string, object>> | undefined): Accounts =>
  Object.fromEntries(
    Object.entries(scope ?? {}).map(([slot, linked]) => [
      slot,
      [linked].flat().flatMap((account) => ("id" in account ? [String(account.id)] : [])),
    ]),
  );
export const saysAlreadyAnswered = (answer: string) => answer.includes(approvalAfterAnswer);
const decided = { jsonrpc: "2.0", id: 1, result: { approval: "ask" } };
const unreadRules = {
  "no answer": () => new Response("The app is busy", { status: 500 }),
  "no decision": () => Response.json({ ...decided, result: {} }),
  "a decision in a failed answer": () => Response.json(decided, { status: 500 }),
  "the decision on another request": () => Response.json({ ...decided, id: 2 }),
  "a decision beside an error": () => Response.json({ ...decided, error: "busy" }),
  "a decision outside the protocol": () => Response.json({ id: 1, result: decided.result }),
  "another request's decision in a stream": () =>
    new Response(`data: ${JSON.stringify({ ...decided, id: 2 })}\n\n`, {
      headers: { "content-type": "text/event-stream" },
    }),
};
export type UnreadRule = keyof typeof unreadRules;
export const everyUnreadRule = Object.keys(unreadRules) as ReadonlyArray<UnreadRule>;
export interface ListedAgain {
  readonly description?: string;
  readonly name: string;
  readonly readOnly: boolean;
  readonly approval?: "per-call";
  readonly revision?: string;
}
export interface SignIn {
  readonly person?: "ada" | "ben";
  readonly policy?: Policy;
  readonly mode?: "native" | "browser" | "model" | null;
  readonly key?: boolean;
}
type Statement = readonly [text: string, parameters: ReadonlyArray<unknown>];
export type Change = ReadonlyArray<Statement>;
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

const resultOf = (text: string) => {
  const line = text.startsWith("{")
    ? text
    : (text
        .split("\n")
        .filter((part) => part.startsWith("data:"))
        .map((part) => part.slice(5).trim())
        .findLast((part) => part !== "") ?? "{}");
  return JSON.parse(line) as {
    readonly result?: { readonly structuredContent?: { readonly requestId?: string } };
    readonly error?: unknown;
  };
};
const answerOf = (text: string) => {
  const { result, error } = resultOf(text);
  return JSON.stringify(result ?? error ?? null)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, "<id>")
    .replace(/[0-9a-f]{32}|call_[0-9a-z]{14}/gu, "<reference>")
    .replace(/durationMs(\\*)":\d+/gu, 'durationMs$1":0');
};

const world = Effect.gen(function* () {
  const pg = yield* emptyPglite;
  const seen = {
    statements: [] as Array<string>,
    catalogs: 0,
    hints: [] as Array<unknown>,
    signIns: [] as Array<unknown>,
    pins: [] as Array<ReadonlyArray<string> | undefined>,
    batches: 0,
    shared: 0,
    missed: 0,
  };
  const failing: { reads: AppReads; connection: () => boolean } = {
    reads: () => false,
    connection: () => false,
  };
  const callBatch: { open: boolean; closed: (() => Promise<unknown>) | undefined } = {
    open: false,
    closed: undefined,
  };
  const unreadable = { tables: undefined as RegExp | undefined };
  const between = { reads: 0, change: undefined as Change | undefined };
  const query = pg.query.bind(pg);
  const write = (change: Change) =>
    pg.transaction(async (changing) => {
      for (const [text, parameters] of change) await changing.query(text, [...parameters]);
    });
  pg.query = (async (statement: string, ...rest: ReadonlyArray<never>) => {
    const boundary = /^(?:begin|commit|rollback)/iu.test(statement);
    if (boundary) callBatch.open = /^begin/iu.test(statement);
    else seen.statements.push(statement);
    if (boundary && callBatch.open) seen.batches += 1;
    if (failing.connection()) throw new Error("The connection was lost");
    if (/^\s*(?:select|with)/iu.test(statement) && unreadable.tables?.test(statement) === true)
      throw new Error("Storage is down");
    const answered = await (/executor_apps|hosted_app_access/u.test(statement) &&
    failing.reads(rest[0] ?? [], callBatch.open)
      ? query("select 1 / 0")
      : query(statement, ...rest));
    if (boundary && !callBatch.open) {
      const { closed } = callBatch;
      callBatch.closed = undefined;
      await closed?.();
    }
    const { change } = between;
    if (change !== undefined && !callBatch.open && --between.reads === 0) {
      between.change = undefined;
      await write(change);
    }
    return answered;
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
    values (${provider}, ${JSON.stringify(desk)}::json),
      (${mailProvider}, ${JSON.stringify(mail)}::json)`;

  const ran: Array<string> = [];
  const used: Array<UsedAccounts> = [];
  const asking = new Map<string, Question>();
  const bodies = new Map<string, Effect.Effect<void>>();
  const during = new Map<string, Effect.Effect<void>>();
  const approvalRules = { unread: undefined as UnreadRule | undefined };
  const listing = { before: Effect.void as Effect.Effect<void> };
  const runtime = yield* appRuntime({
    name: "runtime.stand-in",
    loadBuild: () => Effect.die("The stand-in runtime keeps no builds"),
    build: () => Effect.die("The stand-in runtime builds nothing"),
    asset: () => Effect.succeed(undefined),
    changes: () => Stream.empty,
    invoke: ({ app, command, accounts, approval }, { elicit }) =>
      Effect.gen(function* () {
        if (command.operation === "inspect") {
          yield* listing.before;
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
        }
        if (command.operation !== "call")
          return { ok: false, error: { _tag: "HostRequestInvalid" } };
        const exists = tools.some((tool) => tool.name === command.tool);
        const asks = asking.get(command.tool);
        if (asks === "approval" && approval === undefined)
          return {
            ok: false,
            error: {
              _tag: "HostToolApprovalRequired",
              input: command.input,
              elicitation: question,
            },
          };
        if (exists) {
          ran.push(`${app}.${command.tool}`);
          used.push({ app: idsOf(accounts?.app), user: idsOf(accounts?.user) });
        }
        if (asks === "input") {
          const reply = yield* Effect.promise(() => elicit?.(question) ?? Promise.resolve());
          return { ok: true, value: { app, tool: command.tool, reply } };
        }
        yield* bodies.get(command.tool) ?? Effect.void;
        return exists
          ? { ok: true, value: { app, tool: command.tool } }
          : { ok: false, error: { _tag: "HostToolNotFound" } };
      }),
  });
  const storage = yield* run(makeExecutorStorage({ provider: "postgresql" }));
  const lifecycle = yield* run(hostedResourceLifecycle);
  const rules = hostedAppsHostAccountRules(sql);
  const newFormatLinks = yield* makeNewFormatAccounts({
    sql,
    subject: rules.subject,
    authorize: rules.authorizeLink,
    doorbell: {
      ring: () => Effect.void,
      connect: () => Effect.void,
      background: () => Effect.void,
    },
  }).pipe(Effect.provide(crypto));
  const secret = Redacted.make("0".repeat(64));
  const renewed = { tokens: 0 };
  const today = yield* createExecutor({
    database: storage,
    secret,
    oauth: {
      clientName: "Executor",
      urlPolicy: {},
      httpClient: HttpClient.make((request) =>
        Effect.sync(() => {
          renewed.tokens += 1;
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              access_token: `access-${renewed.tokens}`,
              refresh_token: `refresh-${renewed.tokens}`,
              token_type: "bearer",
              expires_in: 1,
            }),
          );
        }),
      ),
    },
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime),
    hooks: { ...lifecycle.hooks, newFormatAccounts: newFormatLinks },
  } as never).pipe(Effect.provide(crypto));
  const rounds: Array<Round> = [];
  const linkedNew = new Set<string>();
  const keys = new Map<string, string>();
  const capabilities = accountCapabilitiesFetch({
    sql,
    executor: today,
    encryptionKey: secret,
    accountsUrl: rules.appPage(origin),
    members: rules.members,
    mayUse: rules.mayUse,
    mayStart: rules.mayStart,
  });
  const accountFor = async (
    app: string,
    person: string,
    name: string,
    accountOwner: { readonly kind: "app" } | { readonly kind: "user"; readonly userId: string },
    pins: unknown,
  ) => {
    const answered = await capabilities(
      new Request(`http://control.internal/apps/${app}/accounts/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          account: { name, owner: accountOwner },
          use: { caller: person, hostCaller: person, pins },
        }),
      }),
    );
    if (answered === undefined) return "unknown";
    const { ok, value, error } = (await answered.json()) as {
      readonly ok: boolean;
      readonly value?: { readonly token: string };
      readonly error?: { readonly reason: string };
    };
    return ok ? (keys.get(value?.token ?? "") ?? "unknown") : (error?.reason ?? "unknown");
  };
  const host = {
    fetchFor:
      (
        app: string,
        person: Parameters<AppsHost["fetchFor"]>[1],
        source?: Parameters<AppsHost["fetchFor"]>[2],
      ) =>
      async (_url: string, init: RequestInit) => {
        const headers = new Headers(init.headers);
        const answer = (result: object) => Response.json({ jsonrpc: "2.0", id: 1, result });
        const done = { resultType: "complete", structuredContent: { app }, content: [] };
        if (headers.get("mcp-method") === "executor/approval")
          return approvalRules.unread === undefined
            ? answer({ approval: "ask" })
            : unreadRules[approvalRules.unread]();
        if (headers.get("mcp-method") !== "tools/call") return answer(done);
        const tool = headers.get("mcp-name") ?? "";
        ran.push(`${app}.${tool}`);
        used.push({ app: {}, user: { pinned: source?.pins?.accounts ?? [] } });
        seen.pins.push(source?.pins?.accounts);
        const { params } = JSON.parse(await new Response(init.body).text()) as {
          readonly params: { readonly inputResponses?: unknown };
        };
        const answered = params.inputResponses !== undefined;
        if (linkedNew.has(app) && person !== undefined) {
          const { id } = person.user;
          rounds.push({
            app,
            tool,
            answered,
            answers: params.inputResponses,
            service: await accountFor(
              app,
              id,
              "service",
              { kind: "user", userId: id },
              source?.pins,
            ),
            team: await accountFor(app, id, "team", { kind: "app" }, source?.pins),
          });
        }
        if (!answered) await Effect.runPromise(during.get(tool) ?? Effect.void);
        return answer(
          asking.get(tool) === "input" && !answered
            ? {
                resultType: "input_required",
                inputRequests: { go: { method: "elicitation/create", params: question } },
              }
            : done,
        );
      },
    records: () => Effect.succeed({ ok: true, value: true }),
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
        if (key === "executor.mcp.call.reads_shared") seen.shared += 1;
        if (key === "executor.mcp.call.shared_read_missed") seen.missed += 1;
        attribute(key, value);
      };
      return span;
    },
  });
  const selfHostSession = selfHostMcp.pipe(
    Effect.provide(HttpServer.layerServices),
    Effect.provide(settings),
    Effect.provide(crypto),
    Effect.withTracer(tracer),
  );
  const lifetime = yield* Effect.scope;
  const background = {
    runs: false,
    work: new Array<Fiber.Fiber<void>>(),
    expected: undefined as
      | { readonly count: number; readonly started: Deferred.Deferred<void> }
      | undefined,
  };
  let mcp = yield* selfHostSession;
  const cloudSessionWith = Effect.fn(
    function* (reads: SharedReads | undefined) {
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
          Effect.provideService(SharedCallReads, reads),
          Effect.provideService(CallStateCache, calls),
          Effect.provideService(SlugHintCache, slugs),
        );
      const sequential = authenticatedMcp((access, address) =>
        serve(access, address).pipe(Effect.tap(() => remember(access))),
      );
      return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const access = signedIn;
        return access === undefined || request.headers["x-tool"] === "resume"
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
    },
    (session) =>
      session.pipe(
        Effect.provide(HttpServer.layerServices),
        Effect.provide(settings),
        Effect.provide(crypto),
        Effect.withTracer(tracer),
      ),
  );
  const cloudSession = Effect.suspend(() =>
    cloudSessionWith(makeSharedReads(callLine(cloudConnections))),
  );
  const cloudSessions = new Map<string, Effect.Success<typeof cloudSession>>();
  const revoked = new Set<string>();
  const modes = new Map<string, "browser" | "automatic">();
  const origins = { origin, issuer: origin, resourceOrigins: singleResourceOrigin(origin) };
  const bearers = new Map<string, string>();
  const accessOf = (client: string) =>
    Schema.decodeUnknownEffect(McpAccess)({
      userId: caller,
      clientId: client,
      access: { organization, owner, role: "member" },
      grant: {
        id: "grant",
        policy: policies.get(client) ?? everything,
        target: { kind: "mcp", mode: modes.get(client) ?? "model" },
      },
    }).pipe(Effect.orDie);
  const signedIn = (client: string) =>
    Effect.suspend(() =>
      revoked.has(client) ? Effect.fail(new McpUnauthorized()) : accessOf(client),
    );
  const handled = (client: string, request: Request, page = false) =>
    Effect.gen(function* () {
      const answered = { session: "", text: "", status: 0 };
      const served = page ? mcp.approvals : (cloudSessions.get(client) ?? mcp.http);
      yield* HttpEffect.toHandled(served, (_request, response) =>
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
          HttpServerRequest.fromWeb(request),
        ),
      );
      return answered;
    }).pipe(
      Effect.scoped,
      Effect.provideService(McpAuthentication, {
        ...origins,
        authenticate: (headers, named, asked) =>
          bearers.has(client)
            ? mcpBearerAccess(origins, { headers, ...named, organization: asked }).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              )
            : signedIn(headers.get("authorization")?.slice("Bearer ".length) ?? ""),
        browserGrant: () => signedIn(client),
        describe: () => Effect.die("unexpected describe"),
      }),
      Effect.provideService(HostedBackground, (work) =>
        background.runs
          ? Effect.map(Effect.forkIn(work, lifetime), (fiber) => {
              background.work.push(fiber);
              const { expected } = background;
              if (expected !== undefined && background.work.length >= expected.count)
                Deferred.doneUnsafe(expected.started, Exit.void);
              return true;
            })
          : Effect.succeed(false),
      ),
      Effect.provideService(HostedExecutor, Effect.succeed(executor)),
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(McpBackendExtension, selfHostMcpExtension(sql, origin)),
      Effect.provide(crypto),
      Effect.withTracer(tracer),
    );
  const send = (client: string, body: object, session?: string) =>
    handled(
      client,
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bearers.get(client) ?? client}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": protocol,
          ...(session === undefined ? {} : { "mcp-session-id": session }),
          ...("params" in body ? { "x-tool": String(Object(body.params).name) } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      }),
    );
  const sessions = new Map<string, string>();
  const sent = (client: string, params: object) =>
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
        rounds: rounds.length,
      };
      const { text, status } = yield* send(
        client,
        { id: 1, method: "tools/call", params },
        sessions.get(client),
      );
      return {
        status,
        answer: answerOf(text),
        asked: resultOf(text).result?.structuredContent?.requestId,
        ran: ran.slice(before.ran),
        used: used.slice(before.ran),
        rounds: rounds.slice(before.rounds),
        roundsBy: rounds.length,
        statements: seen.statements.slice(before.statements),
        catalogs: seen.catalogs - before.catalogs,
        hints: seen.hints.slice(before.hints),
        signIns: seen.signIns.slice(before.signIns),
        pins: seen.pins.slice(before.pins),
      };
    });
  const ask = (client: string, by: Way, paths: ReadonlyArray<string>) =>
    sent(client, requestOf(by, paths));
  const serveNew = (app: AppId) =>
    Effect.gen(function* () {
      const deployment = `dpl_new_${app}`;
      yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, mcp_path, tools, skills, listed_at, refreshed_at)
        values (${deployment}, ${app}, ${owner}, ${`bld_${app}`},
          ${JSON.stringify({ accounts: newFormatAccounts, settings: [], publicPaths: [] })}::jsonb, '/mcp',
          ${JSON.stringify(tools.map((tool) => ({ ...tool, description: "", inputSchema: { type: "object" } })))}::jsonb,
          '[]'::jsonb, now(), now()) on conflict do nothing`;
      yield* sql`insert into apps_host_active (app, deployment) values (${app}, ${deployment})
        on conflict do nothing`;
    });
  const deployment = (app: AppId, slots: Slots, version: string): Change => [
    [
      `insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values ($1, $2, $3, $4, $5::json, now(), 1) on conflict do nothing`,
      [
        version,
        `code_${app}`,
        owner,
        `bld_${app}`,
        JSON.stringify({
          accounts: Object.fromEntries(
            Object.entries(slots).map(([name, slot]) => [
              name,
              name === "mail"
                ? { ...slot, provider: mailProvider, definition: mail }
                : { ...slot, provider, definition: desk },
            ]),
          ),
        }),
      ],
    ],
    ["update executor_apps set active_deployment = $1 where id = $2", [version, app]],
  ];
  const account = (person: string) =>
    Effect.suspend(() => {
      const key = `key-${keys.size}`;
      return executor.managedAccounts
        .add({ owner, provider, method: "key", fields: Redacted.make({ key }) } as never)
        .pipe(
          Effect.map(({ id }) => {
            keys.set(key, id);
            return id as AccountId;
          }),
          Effect.provideService(CurrentUserId, person),
          Effect.orDie,
        );
    });
  const linkRow = (app: AppId, slot: string, id: string, at: number, shared = false): Statement => [
    `insert into hosted_app_account_links
      (app, requirement, subject, account, linked_by, created_at)
      values ($1, $2, $3, $4, $5, to_timestamp($6))`,
    [app, slot, shared ? null : caller, id, shared ? creator : caller, at],
  ];
  const newLinkRow = (app: AppId, slot: string, id: string, at: number): Statement => [
    `insert into apps_host_account_links
      (app, name, owner_kind, user_id, account, linked_by, created_at)
      values ($1, $2, $3, $4, $5, $6, to_timestamp($7))`,
    slot === "team"
      ? [app, slot, "app", null, id, creator, at]
      : [app, slot, "user", caller, id, caller, at],
  ];
  const make = (change: Change) => Effect.promise(() => write(change));
  let clients = 0;
  let apps = 0;
  let deployments = 0;
  let linked = 0;
  const newClient = (policy: Policy = everything) => {
    const client = `client-${++clients}`;
    policies.set(client, policy);
    return client;
  };

  const signIn = ({ person = caller, policy = everything, mode = null, key = false }: SignIn) =>
    Effect.gen(function* () {
      const client = `${key ? "exp_" : ""}stored-${++clients}`;
      const hash = yield* Effect.promise(() => hashApiKey(client));
      bearers.set(client, client);
      const resource = JSON.stringify([`${origin}/mcp`]);
      yield* make(
        key
          ? [
              [
                `insert into apikey (id, "configId", name, key, "referenceId", enabled,
                  "rateLimitEnabled", "requestCount", "createdAt", "updatedAt", metadata)
                  values ($1, 'default', 'key', $2, $3, true, false, 0, now(), now(), $4)`,
                [client, hash, person, JSON.stringify({ organization })],
              ],
            ]
          : [
              [
                `insert into "oauthClient" (id, "clientId", "redirectUris", name)
                  values ($1, $1, '[]'::jsonb, 'Agent')`,
                [client],
              ],
              [
                `insert into "mcpGrant" (id, "userId", "clientId", resource, policy, revoked, mode)
                  values ($1, $2, $1, $3, $4, false, $5)`,
                [client, person, organization, JSON.stringify(policy), mode],
              ],
              [
                `insert into "oauthConsent" (id, "clientId", "userId", "referenceId", resources,
                  scopes, "createdAt", "updatedAt")
                  values ($1, $1, $2, $1, $3::jsonb, '["mcp"]'::jsonb, now(), now())`,
                [client, person, resource],
              ],
              [
                `insert into "oauthAccessToken" (id, token, "clientId", "userId", "referenceId",
                  resources, "expiresAt", "createdAt", scopes)
                  values ($1, $2, $1, $3, $1, $4::jsonb, now() + interval '1 hour', now(),
                    '["mcp"]'::jsonb)`,
                [client, hash, person, resource],
              ],
              [
                `insert into "oauthResource" (id, identifier, name) values ($1, $1, 'MCP')
                  on conflict do nothing`,
                [`${origin}/mcp`],
              ],
            ],
      );
      return client;
    }).pipe(Effect.orDie);

  const pageOf = (client: string, requestId: string | undefined) => {
    const page = new URL(`${origin}/mcp/approve/${requestId}`);
    page.searchParams.set("sessionId", sessions.get(client) ?? "");
    page.searchParams.set("grantId", "grant");
    return page;
  };

  return {
    newClient,
    newCloudClient: (policy?: Policy) =>
      Effect.gen(function* () {
        const client = newClient(policy);
        cloudSessions.set(client, yield* cloudSession);
        return client;
      }),
    signIn: (asks: SignIn, line: SharedReads | undefined) =>
      Effect.gen(function* () {
        const client = yield* signIn(asks);
        cloudSessions.set(client, yield* cloudSessionWith(line));
        return client;
      }),
    anotherSession: (client: string) =>
      Effect.sync(() => {
        const again = `${client}-again-${++clients}`;
        bearers.set(again, bearers.get(client) ?? client);
        const served = cloudSessions.get(client);
        if (served !== undefined) cloudSessions.set(again, served);
        return again;
      }),
    grantTo: (client: string, policy: Policy) =>
      make([[`update "mcpGrant" set policy = $1 where id = $2`, [JSON.stringify(policy), client]]]),
    endGrant: (client: string) =>
      make([[`update "mcpGrant" set revoked = true where id = $1`, [client]]]),
    endKey: (client: string) => make([["delete from apikey where id = $1", [client]]]),
    counts: () => ({
      batches: seen.batches,
      shared: seen.shared,
      missed: seen.missed,
      ran: ran.length,
    }),
    readsOf: (app: AppId, accounts: ReadonlyArray<string> | undefined) =>
      executor[PrefetchHost].invocation({
        app,
        owner,
        known:
          accounts === undefined
            ? undefined
            : {
                accounts: { app: {}, user: { service: accounts as ReadonlyArray<AccountId> } },
                hint: undefined,
              },
      }).key,
    recorded: (client: string) =>
      sql<{
        readonly id: string;
        readonly status: string;
        readonly tool: string | null;
        readonly kind: string | null;
      }>`
        select id, status, tool, kind from hosted_tool_calls where source_id = ${client}
        order by started_at, id`.pipe(Effect.orDie),
    keyUsed: (client: string) =>
      sql`select 1 from apikey where id = ${client} and "lastRequest" is not null`.pipe(
        Effect.map((rows) => rows.length === 1),
        Effect.orDie,
      ),
    newBrowserClient: (policy: Policy) => {
      const client = newClient(policy);
      modes.set(client, "browser");
      return client;
    },
    acceptApprovals: (client: string) => {
      modes.set(client, "automatic");
    },
    approveOnPage: (client: string, requestId: string | undefined) => {
      return handled(
        client,
        new Request(pageOf(client, requestId), {
          method: "POST",
          headers: { origin, "content-type": "application/json" },
          body: JSON.stringify({ response: { action: "accept", content: {} } }),
        }),
        true,
      );
    },
    openPage: (client: string, requestId: string | undefined) =>
      handled(client, new Request(pageOf(client, requestId)), true),
    collect: (client: string, requestId: string | undefined) =>
      sent(client, { name: "resume", arguments: { requestId } }),
    revoke: (client: string) => revoked.add(client),
    regrant: (client: string, policy: Policy) => policies.set(client, policy),
    ask: (client: string, by: Way, ...paths: ReadonlyArray<string>) => ask(client, by, paths),
    askFresh: (client: string, by: Way, ...paths: ReadonlyArray<string>) =>
      ask(newClient(policies.get(client)), by, paths),
    askOne: (client: string, path: string) =>
      sent(client, { name: "call", arguments: { calls: { path: `tools.${path}`, input: {} } } }),
    program: (client: string, code: string) =>
      sent(client, { name: "execute", arguments: { code } }),
    accept: (client: string, requestId: string | undefined) =>
      sent(client, {
        name: "resume",
        arguments: { requestId, response: { action: "accept", content: {} } },
      }),
    roundsSince: ({ roundsBy }: { readonly roundsBy: number }) => rounds.slice(roundsBy),
    decline: (client: string, requestId: string | undefined) =>
      sent(client, {
        name: "resume",
        arguments: { requestId, response: { action: "decline" } },
      }),
    listAgain: (app: AppId, listed: ReadonlyArray<ListedAgain>) =>
      sql`update apps_host_deployments set tools = ${JSON.stringify(
        listed.map((tool) => ({ description: "", inputSchema: { type: "object" }, ...tool })),
      )}::jsonb where app = ${app}`.pipe(Effect.asVoid, Effect.orDie),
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
        yield* make(deployment(id, options.account === true ? oneAccount : {}, version));
        return id;
      }).pipe(Effect.orDie),
    link: (app: AppId) =>
      Effect.tap(account(caller), (id) => make([linkRow(app, "service", id, ++linked)])),
    ownAccount: account(caller),
    sharedAccount: account(creator),
    reconnect: (id: AccountId) =>
      executor.managedAccounts
        .replaceCredentials({ account: id, owner, fields: Redacted.make({}) } as never)
        .pipe(Effect.provideService(CurrentUserId, caller), Effect.asVoid, Effect.orDie),
    renewedTokens: () => renewed.tokens,
    mailAccount: Effect.gen(function* () {
      const id = yield* account(caller);
      const db = database(storage);
      const credentials = yield* aesGcmCredentials(secret, globalThis.crypto as Crypto);
      const fields = { access_token: "access-0" };
      yield* db.updateMany("accounts", {
        where: (b) => b("id", "=", id),
        set: {
          provider: mailProvider,
          method: "oauth",
          encryptedCredentials: yield* credentials.encrypt(id, Redacted.make(fields)),
        } as never,
      });
      yield* db.create("oauthGrants", {
        id,
        encrypted: yield* credentials.encrypt(
          id,
          Redacted.make({
            server: {
              issuer: mailServer,
              authorization_endpoint: `${mailServer}/authorize`,
              token_endpoint: `${mailServer}/token`,
            },
            client: { client_id: "client", token_endpoint_auth_method: "none" },
            refreshToken: "refresh-0",
            response: tokens,
            expiresAt: 1,
            fields,
          }),
        ),
        status: "ready_seeded",
        updatedAt: DateTime.toDateUtc(yield* DateTime.now),
      });
      return id;
    }).pipe(Effect.orDie),
    links: (app: AppId, own: Accounts, shared: Accounts = {}): Change => [
      ["delete from hosted_app_account_links where app = $1", [app]],
      ...[own, shared].flatMap((scope) =>
        Object.entries(scope).flatMap(([slot, ids]) =>
          ids.map((id, index) => linkRow(app, slot, id, index + 1, scope === shared)),
        ),
      ),
    ],
    newLinks: (app: AppId, linked: Accounts): Change => {
      linkedNew.add(app);
      return [
        ["delete from apps_host_account_links where app = $1", [app]],
        ...Object.entries(linked).flatMap(([slot, ids]) =>
          ids.map((id, index) => newLinkRow(app, slot, id, index + 1)),
        ),
      ];
    },
    restart: (client: string) =>
      Effect.gen(function* () {
        sessions.delete(client);
        if (cloudSessions.has(client)) cloudSessions.set(client, yield* cloudSession);
        else mcp = yield* Scope.provide(selfHostSession, lifetime);
      }),
    deploy: (app: AppId, slots: Slots): Change =>
      deployment(app, slots, `dpl_${app}_${++deployments}`),
    make,
    afterReads: <A extends object, E, R>(
      reads: number,
      change: Change,
      work: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          between.reads = reads;
          between.change = change;
        }),
        () => Effect.map(work, (result) => ({ ...result, changed: between.change === undefined })),
        () =>
          Effect.sync(() => {
            between.change = undefined;
          }),
      ),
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
    whileConnectionsBreak: <A, E, R>(breaks: () => boolean, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          failing.connection = breaks;
        }),
        () => work,
        () =>
          Effect.sync(() => {
            failing.connection = () => false;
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
    whileListing: <A, E, R>(before: Effect.Effect<void>, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          listing.before = before;
          background.runs = true;
        }),
        () => work,
        () =>
          Effect.sync(() => {
            listing.before = Effect.void;
            background.runs = false;
          }),
      ),
    backgroundStarts: (count: number) =>
      Effect.sync(() => {
        const started = Deferred.makeUnsafe<void>();
        background.expected = { count, started };
        return Deferred.await(started);
      }),
    backgroundWork: Effect.suspend(() => Fiber.awaitAll(background.work.splice(0))).pipe(
      Effect.asVoid,
    ),
    whileAsking: <A, E, R>(tool: string, asks: Question, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => asking.set(tool, asks)),
        () => work,
        () => Effect.sync(() => asking.delete(tool)),
      ),
    whileUnreadable: <A, E, R>(tables: RegExp, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          unreadable.tables = tables;
        }),
        () => work,
        () =>
          Effect.sync(() => {
            unreadable.tables = undefined;
          }),
      ),
    whileRulesUnread: <A, E, R>(reason: UnreadRule, work: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          approvalRules.unread = reason;
        }),
        () => work,
        () =>
          Effect.sync(() => {
            approvalRules.unread = undefined;
          }),
      ),
    whileItRuns: <A, E, R>(
      tool: string,
      change: Effect.Effect<void>,
      work: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.sync(() => during.set(tool, change)),
        () => work,
        () => Effect.sync(() => during.delete(tool)),
      ),
    settledActivity: (app: AppId) =>
      Effect.gen(function* () {
        for (let tries = 0; ; tries++) {
          const rows = yield* sql<{ readonly status: string }>`
            select status from hosted_tool_calls
              where app_id = ${app} and status <> 'awaiting-approval'`.pipe(Effect.orDie);
          if (rows.length > 0 || tries === 40) return rows.map(({ status }) => status);
          yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 25)));
        }
      }),
    whileFailing: <A, E, R>(
      operation: "delete" | "insert" | "update",
      table: string,
      work: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.promise(() =>
          pg.exec(`create or replace function storage_down() returns trigger language plpgsql
              as $$ begin raise exception 'storage is down'; end $$;
            create trigger storage_down before ${operation} on ${table}
              for each row execute function storage_down();`),
        ),
        () => work,
        () => Effect.promise(() => pg.exec(`drop trigger storage_down on ${table};`)),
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
