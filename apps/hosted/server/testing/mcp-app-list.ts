import {
  appsHostBackend,
  appsHostNativeApps,
  withAppsHost,
  type AppsHostOptions,
} from "@executor-js/apps-host/portable";
import { grantAuthorization } from "@executor-js/mcp-auth";
import type { ToolMode } from "@executor-js/mcp/tool-mode";
import {
  AccountId,
  AppId,
  OwnerId,
  StorageError,
  ToolName,
  ToolSearchListing,
  VersionId,
  linkedRequirements,
  makeExecutorStorage,
  type AppAccounts,
  type Executor,
} from "@executor-js/sdk/core";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
  type Scope,
  Tracer,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpEffect, HttpServer, type HttpServerRequest } from "effect/http";
import { SqlClient, Statement } from "effect/sql";
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { CurrentUserId } from "../src/contracts/auth.ts";
import { CurrentPolicy } from "../src/contracts/authorization.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  McpAccess,
  McpAuthentication,
  McpBackendExtension,
  type McpBackendExtender,
} from "../src/contracts/mcp.ts";
import { CurrentOrganization } from "../src/contracts/organization.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { callerLinkedAccounts } from "../src/implementation/app-accounts.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { dispatchHostedMcp, makeHostedMcp } from "../src/implementation/mcp-http.ts";
import { hostedMcpBackend } from "../src/implementation/mcp.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";
import {
  callerReads,
  CurrentCallerReads,
  makeSharedReads,
  type CallerReads,
} from "../src/implementation/shared-reads.ts";

export type Slot = "none" | "one" | "many";
export interface VersionShape {
  readonly mine: Slot;
  readonly team: Slot;
  readonly swapped: boolean;
}
export interface AppShape {
  readonly versions: readonly [VersionShape, VersionShape];
  readonly format: "today" | "new" | "undeployed";
  readonly audience: "everyone" | "private";
  readonly own: number;
  readonly shared: number;
}
export type GrantShape = "everything" | "even apps" | "one account" | "an account each";
export type Person = "ada" | "ben";
export interface LinkShape {
  readonly app: number;
  readonly slot: "mine" | "team";
  readonly subject: Person | null;
  readonly account: AccountId;
}

const owner = OwnerId.make("organization:org_here");
const origin = "https://executor.example";
export const appId = (index: number) => AppId.make(`app_${index}`);
export const tool = ToolName.make("sync");
export const versionId = (index: number, version: 0 | 1 | "new") =>
  VersionId.make(`dpl_${index}_${version}`);
export const account = (person: Person, index: number) => AccountId.make(`acc_${person}_${index}`);
export const outsideAccounts = [
  { id: AccountId.make("acc_departed"), organization: "org_here", person: "cyd" },
  { id: AccountId.make("acc_elsewhere"), organization: "org_elsewhere", person: "ada" },
] as const;
const pageTool = {
  name: "open",
  description: "Opens the app's page",
  inputSchema: { type: "object" },
  readOnly: true,
  ui: { resourceUri: "ui://page" },
};
const icon = `data:image/svg+xml;base64,${"PHN2Zy8+".repeat(200)}`;

const requirements = (shape: VersionShape) => ({
  icons: [{ src: icon }],
  accounts: Object.fromEntries(
    (["mine", "team"] as const).flatMap((slot) =>
      shape[slot] === "none"
        ? []
        : [
            [
              slot,
              {
                scope: (slot === "mine") === shape.swapped ? "app" : "user",
                provider: "prv_any",
                definition: {
                  name: "Any",
                  auth: { key: { type: "secrets", label: "Key", fields: {} } },
                },
                cardinality: shape[slot],
              },
            ],
          ],
    ),
  ),
});

export const shownBy = (listed: { readonly tools: ReadonlyArray<{ readonly name: string }> }) => [
  ...new Set(
    listed.tools.flatMap(({ name }) => {
      const app = /^notes_(\d+)_/u.exec(name)?.[1];
      return app === undefined ? [] : [Number(app)];
    }),
  ),
];

const readsOfAList = {
  "new-format apps": (statement: string) =>
    statement.includes("a.app, a.deployment") && statement.includes("e.owner = "),
  "app list": (statement: string) =>
    statement.includes('"executor_apps"."owner" = ') &&
    statement.includes('ORDER BY "executor_apps"."id"'),
  access: (statement: string) => statement.startsWith("select m.id, m.role, p.id"),
};
export type ReadOfAList = keyof typeof readsOfAList;
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

export const outcome = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.match(work, {
    onSuccess: (answered) => ({ answered }),
    onFailure: (error) => ({ refused: JSON.parse(JSON.stringify(error)) as { _tag: string } }),
  });

export const appListHost = (apps: ReadonlyArray<AppShape>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* sql`create table organization (id text primary key)`;
    yield* sql`create table "user" (id text primary key)`;
    yield* sql`create table member (id text primary key, "organizationId" text not null,
      "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
    yield* migrateGroups;
    yield* migrateResourceAccess;
    yield* migrateOrganizationRemovals;
    yield* migrateAppAccountLinks;
    yield* migratePersonalAccounts;
    yield* sql`insert into organization values ('org_here')`;
    yield* sql`insert into executor_providers (id, definition) values ('prv_any', '{}'::json)`;
    for (const person of ["ada", "ben"] as const) {
      yield* sql`insert into "user" values (${person})`;
      yield* sql`insert into member values (${`mem_${person}`}, 'org_here', ${person}, 'member')`;
      for (const index of [0, 1]) {
        yield* sql`insert into executor_accounts
          (id, owner, provider, method, label, encrypted_credentials, created_at)
          values (${account(person, index)}, ${owner}, 'prv_any', 'key', ${`${person} ${index}`},
            ''::bytea, now())`;
        yield* sql`insert into hosted_account_access
          (account_id, organization_id, kind, personal_user_id)
          values (${account(person, index)}, 'org_here', 'personal', ${person})`;
      }
    }
    const executor: Executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
    } as never);
    const wrapped = yield* withAppsHost({
      migrate: migrateAppsHost,
      sql,
      toolSearch: storage.toolSearch,
      markdown: markdownRefusals,
      start: () => Effect.die(new Error("Listing apps started the app host")),
      appUrl: () => Effect.succeed(origin),
    } as unknown as AppsHostOptions)(executor);
    yield* sql`insert into organization values ('org_elsewhere')`;
    yield* sql`insert into "user" values ('cyd')`;
    yield* sql`insert into member values ('mem_elsewhere', 'org_elsewhere', 'ada', 'owner')`;
    for (const { id, organization, person } of outsideAccounts) {
      yield* sql`insert into executor_accounts
        (id, owner, provider, method, label, encrypted_credentials, created_at)
        values (${id}, ${`organization:${organization}`}, 'prv_any', 'key', ${id}, ''::bytea, now())`;
      yield* sql`insert into hosted_account_access
        (account_id, organization_id, kind, personal_user_id)
        values (${id}, ${organization}, 'personal', ${person})`;
    }
    const link = ({ app, slot, subject, account }: LinkShape) =>
      sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
        values (${appId(app)}, ${slot}, ${subject}, ${account}, 'ben') on conflict do nothing`;
    const unlink = ({ app, slot, subject, account }: LinkShape) =>
      sql`delete from hosted_app_account_links where app = ${appId(app)} and requirement = ${slot}
        and subject is not distinct from ${subject} and account = ${account}`;
    for (const [index, shape] of apps.entries()) {
      const id = appId(index);
      const code = `code_${index}`;
      for (const version of [0, 1] as const)
        yield* sql`insert into executor_deployments
          (id, code, owner, build, requirements, created_at, file_count)
          values (${versionId(index, version)}, ${code}, ${owner}, 'bld_any',
            ${JSON.stringify(requirements(shape.versions[version]))}::json, now(), 1)`;
      yield* sql`insert into executor_apps (id, code, owner, name, slug, active_deployment, created_at)
        values (${id}, ${code}, ${owner}, ${`notes ${index}`}, ${`notes-${index}`},
          ${shape.format === "today" ? versionId(index, 0) : null}, now())`;
      if (shape.format === "new") {
        yield* sql`insert into apps_host_deployments
          (id, app, owner, build, description, tools, skills, listed_at, refreshed_at)
          values (${versionId(index, "new")}, ${id}, ${owner}, 'bld_any', '{}'::jsonb,
            ${JSON.stringify([pageTool])}::jsonb, '[]'::jsonb, now(), now())`;
        yield* sql`insert into apps_host_active (app, deployment)
          values (${id}, ${versionId(index, "new")})`;
      }
      yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${id}, 'org_here', 'ben', ${shape.audience})`;
      for (const slot of ["mine", "team"]) {
        for (const linked of Array.from({ length: shape.own }).keys())
          yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
            values (${id}, ${slot}, 'ada', ${account("ada", linked)}, 'ada')`;
        for (const linked of Array.from({ length: shape.shared }).keys())
          yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
            values (${id}, ${slot}, null, ${account("ben", linked)}, 'ben')`;
      }
    }
    const calledWith: Array<AppAccounts | undefined> = [];
    const served = {
      ...wrapped,
      tools: {
        ...wrapped.tools,
        searchable: ({ app, version, accounts }: Parameters<Executor["tools"]["searchable"]>[0]) =>
          version === undefined || accounts === undefined
            ? Effect.fail(new StorageError())
            : Effect.succeed({
                listing: ToolSearchListing.make(app),
                version,
                accounts,
                routers: [],
              }),
        search: ({ targets }: Parameters<Executor["tools"]["search"]>[0]) =>
          Effect.succeed({
            items: targets.map(({ app }, target) => ({
              target,
              also: [],
              tool: {
                ...pageTool,
                name: ToolName.make(pageTool.name),
                app,
                version: VersionId.make("dpl_any"),
              },
            })),
            remaining: 0,
            missing: [],
          }),
        call: ({ accounts }: Parameters<Executor["tools"]["call"]>[0]) =>
          Effect.sync(() => {
            calledWith.push(accounts);
            return { status: "completed" as const, value: null };
          }),
      },
    } satisfies Executor;
    const extensionFor =
      (namesOwner: boolean): McpBackendExtender =>
      (backend, request) => {
        const extended = appsHostBackend(served, backend, {
          restrict: (hosted) => hosted,
          admit: (app) => request.admit(AppId.make(app)),
          unversioned: (app) => request.unversioned(AppId.make(app)),
          authorizeCall: (app, tool) => request.authorizeCall(AppId.make(app), tool),
          recordCall: request.recordCall,
          recordResume: request.recordResume,
          pins: (app) => request.pins(AppId.make(app)),
          listing: "backend",
          ...(namesOwner ? { owner: request.owner } : {}),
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
    const access = (grant: GrantShape, toolMode: ToolMode = "legacy", person: Person = "ada") =>
      Schema.decodeUnknownSync(McpAccess)({
        userId: person,
        clientId: "client",
        access: { organization: "org_here", owner, role: "member" },
        grant: {
          id: "grant",
          target: { kind: "mcp", mode: "model", toolMode },
          policy:
            grant === "everything"
              ? { kind: "all" }
              : {
                  kind: "tools",
                  approval: "client",
                  apps: apps.flatMap((_app, index) =>
                    grant === "even apps" && index % 2 === 1
                      ? []
                      : [
                          {
                            app: appId(index),
                            tools: { kind: "all" },
                            ...(grant === "even apps"
                              ? {}
                              : {
                                  targets: [
                                    { kind: "app" },
                                    {
                                      kind: "account",
                                      id: account("ada", grant === "one account" ? 0 : index % 2),
                                    },
                                  ],
                                }),
                          },
                        ],
                  ),
                },
        },
      });
    const servicesFor = (namesOwner: boolean) =>
      Context.make(HostedExecutor, Effect.succeed(served)).pipe(
        Context.add(GroupDatabase, Effect.succeed(sql)),
        Context.add(McpBackendExtension, extensionFor(namesOwner)),
      );
    const services = servicesFor(true);
    const caller = (grant: GrantShape, person?: Person) =>
      Context.make(CurrentOrganization, access(grant).access).pipe(
        Context.add(CurrentPolicy, grantAuthorization(access(grant).grant.policy)),
        Context.add(CurrentUserId, access(grant, undefined, person).userId),
        Context.merge(services),
      );
    const request = (grant: GrantShape, reads?: CallerReads, person?: Person) =>
      hostedMcpBackend.pipe(Effect.provideContext(caller(grant, person)), (backend) =>
        reads === undefined ? backend : Effect.provideService(backend, CurrentCallerReads, reads),
      );

    const accountsAlone = (grant: GrantShape, app: AppId, person?: Person) =>
      Effect.gen(function* () {
        const found = yield* served.apps.get({ owner, app });
        return linkedRequirements(
          found.requirements.accounts,
          "user",
          (yield* callerLinkedAccounts([app])).map((link) => ({
            requirement: link.requirement,
            account: link,
          })),
        );
      }).pipe(Effect.provideContext(caller(grant, person)));

    const sharedReadsOf = Effect.fn(function* (
      callers: ReadonlyArray<{ readonly grant: GrantShape; readonly person?: Person }>,
    ) {
      const shared = makeSharedReads();
      const readsOf = callers.map(({ grant, person }) =>
        callerReads(shared, access(grant, undefined, person), { mode: "model" }),
      );
      const busy = yield* Effect.forEach([...readsOf, ...readsOf], (reads) =>
        Effect.forkChild(reads.share("discoveryAccess", Effect.never, Effect.never), {
          startImmediately: true,
        }),
      );
      const waitTogether = <A, E, R>(requests: ReadonlyArray<Effect.Effect<A, E, R>>) =>
        Effect.gen(function* () {
          const waiting = yield* Effect.forEach(requests, (request) =>
            Effect.forkChild(request, { startImmediately: true }),
          );
          yield* Effect.forEach(busy, Fiber.interrupt, { discard: true });
          return yield* Effect.forEach(waiting, Fiber.join);
        });
      return { readsOf, waitTogether };
    });
    const sharedReads = Effect.map(
      sharedReadsOf([{ grant: "everything" }]),
      ({ readsOf: [reads], waitTogether }) => ({ reads, waitTogether }),
    );

    const recorded = <A, E, R>(
      work: Effect.Effect<A, E, R>,
      fault?: { readonly read: ReadOfAList; readonly how: "fails" | "waits for the app list" },
    ) =>
      Effect.gen(function* () {
        const textOf = (span: Tracer.Span) => String(span.attributes.get("db.query.text"));
        const sent: Array<{
          readonly span: Tracer.Span;
          readonly during: ReadonlyArray<Tracer.Span>;
        }> = [];
        const running = new Set<Tracer.Span>();
        const appsListed = yield* Deferred.make<void>();
        const value = yield* work.pipe(
          Effect.provideService(Statement.CurrentTransformer, (statement) => {
            if (fault === undefined || !readsOfAList[fault.read](statement.compile()[0]))
              return Effect.succeed(statement);
            return fault.how === "fails"
              ? Effect.succeed(sql`select * from a_table_that_is_not_there`)
              : Effect.as(Effect.raceFirst(Deferred.await(appsListed), settle), statement);
          }),
          Effect.withTracer(
            Tracer.make({
              span: (options) => {
                const span = new Tracer.NativeSpan(options);
                if (options.kind !== "client") return span;
                sent.push({ span, during: [...running] });
                running.add(span);
                const end = span.end.bind(span);
                span.end = (at, exit) => {
                  running.delete(span);
                  if (readsOfAList.access(textOf(span)))
                    Deferred.doneUnsafe(appsListed, Effect.void);
                  end(at, exit);
                };
                return span;
              },
            }),
          ),
        );
        return {
          value,
          statements: sent.map(({ span }) => textOf(span)),
          during: sent.map(({ during }) => during.map(textOf)),
        };
      });

    const mcp = (grant: GrantShape, toolMode?: ToolMode, namesOwner = true) =>
      Effect.gen(function* () {
        const handler = yield* makeHostedMcp(true).pipe(Effect.provide(HttpServer.layerServices));
        let session: string | undefined;
        let sent = 0;
        const message = (method: string, params: object) => ({ jsonrpc: "2.0", method, params });
        const post = (body: () => unknown, signal?: AbortSignal) =>
          Effect.gen(function* () {
            const answer = HttpEffect.toWebHandlerWith<
              never,
              HttpServerRequest.HttpServerRequest | Scope.Scope
            >(yield* Effect.context<never>())(
              dispatchHostedMcp(
                access(grant, toolMode),
                { mode: "model" },
                handler.http,
                true,
              ).pipe(
                Effect.provideContext(servicesFor(namesOwner)),
                Effect.provideService(CurrentUserId, "ada"),
                Effect.provideService(McpAuthentication, {
                  origin,
                  authenticate: () => Effect.succeed(access(grant, toolMode)),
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
                  body: JSON.stringify(body()),
                  ...(signal === undefined ? {} : { signal }),
                }),
              ),
            );
            session ??= response.headers.get("mcp-session-id") ?? undefined;
            const text = yield* Effect.promise(() => response.text());
            const events = text
              .split("\n")
              .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trim()] : []));
            const last = text.startsWith("{") ? text : events.findLast((data) => data !== "");
            return last === undefined ? undefined : JSON.parse(last).result;
          });
        const asked = (method: string, params: object) => ({
          ...message(method, params),
          id: ++sent,
        });
        const send = (method: string, params: object = {}) => post(() => asked(method, params));
        yield* send("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "0" },
        });
        yield* post(() => message("notifications/initialized", {}));
        const stoppedDuring = (read: ReadOfAList) =>
          Effect.gen(function* () {
            const connection = new AbortController();
            const reached = yield* Deferred.make<void>();
            const held = yield* Deferred.make<void>();
            let stopped = false;
            const list = yield* post(() => asked("tools/list", {}), connection.signal).pipe(
              Effect.provideService(Statement.CurrentTransformer, (statement) =>
                readsOfAList[read](statement.compile()[0])
                  ? Deferred.succeed(reached, undefined).pipe(
                      Effect.andThen(Deferred.await(held)),
                      Effect.onInterrupt(() =>
                        Effect.sync(() => {
                          stopped = true;
                        }),
                      ),
                      Effect.as(statement),
                    )
                  : Effect.succeed(statement),
              ),
              Effect.forkChild,
            );
            yield* Effect.raceFirst(Deferred.await(reached), Fiber.await(list));
            connection.abort();
            yield* settle;
            const atOnce = stopped;
            yield* Deferred.succeed(held, undefined);
            yield* Fiber.join(list);
            return atOnce;
          });
        return {
          send,
          batch: (methods: ReadonlyArray<string>) =>
            post(() => methods.map((method) => asked(method, {}))),
          stoppedDuring,
        };
      });

    return {
      request,
      accountsAlone,
      sharedReads,
      sharedReadsOf,
      calledWith,
      link,
      unlink,
      linkUnreadableAccount: (index: number) =>
        Effect.gen(function* () {
          yield* sql`insert into executor_accounts
            (id, owner, provider, method, label, encrypted_credentials, created_at)
            values ('unreadable', ${owner}, 'prv_any', 'key', 'unreadable', ''::bytea, now())`;
          yield* sql`insert into hosted_account_access
            (account_id, organization_id, kind, personal_user_id)
            values ('unreadable', 'org_here', 'personal', 'ben')`;
          yield* sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by)
            values (${appId(index)}, 'team', null, 'unreadable', 'ben')`;
        }),
      recorded,
      mcp,
      activate: (index: number, version: 0 | 1) =>
        executor.apps.activate({ owner, app: appId(index), version: versionId(index, version) }),
      makePrivate: (index: number) =>
        sql`update hosted_app_access set audience = 'private' where id = ${appId(index)}`,
      loseVersion: (index: number, version: 0 | 1, lost: "removed" | "unreadable") =>
        Effect.gen(function* () {
          const id = versionId(index, version);
          yield* sql`set session_replication_role = replica`;
          yield* lost === "removed"
            ? sql`delete from executor_deployments where id = ${id}`
            : sql`update executor_deployments set requirements = '{"accounts": 1}' where id = ${id}`;
          yield* sql`set session_replication_role = origin`;
        }),
    };
  });

export const appListDatabase = Layer.mergeAll(
  pgliteLayer(),
  SecureRandom.layerWebCrypto,
  Digest.layerWebCrypto,
);
