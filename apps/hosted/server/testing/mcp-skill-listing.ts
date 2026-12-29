import { createHash } from "node:crypto";
import {
  appsHostBackend,
  appsHostNativeApps,
  withAppsHost,
  type AppsHostOptions,
} from "@executor-js/apps-host/portable";
import { grantAuthorization } from "@executor-js/mcp-auth";
import {
  AccountId,
  AppId,
  OwnerId,
  VersionId,
  makeExecutorStorage,
  type Executor,
} from "@executor-js/sdk/core";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
  type Scope,
  Semaphore,
  Tracer,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpEffect, HttpServer, type HttpServerRequest } from "effect/http";
import { SqlClient, Statement } from "effect/sql";
import { migrateAppsHost } from "../../../../packages/apps-host/src/node/storage-migrations.ts";
import { pgliteLayer } from "../../../../packages/fumadb-effect/src/implementation/pglite.ts";
import { createExecutor } from "../../../../packages/sdk/src/implementation/create.ts";
import {
  declarationLimits,
  type DurableEntry,
} from "../../../../packages/sdk/src/contracts/declarations.ts";
import { makeDeclarationCache } from "../../../../packages/sdk/src/implementation/declarations.ts";
import { markdownRefusals } from "../../../../packages/sdk/src/implementation/markdown.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../../../../packages/sdk/src/implementation/runtime.ts";
import { writeVersionSource } from "../../../../packages/sdk/src/implementation/version-source.ts";
import { memoryRepositories } from "../../../../packages/sdk/src/testing.ts";
import { AuthenticationUnavailable, CurrentUserId } from "../src/contracts/auth.ts";
import { CurrentPolicy } from "../src/contracts/authorization.ts";
import { HostedExecutor } from "../src/contracts/executor.ts";
import { GroupDatabase } from "../src/contracts/groups.ts";
import {
  McpAccess,
  McpAuthentication,
  McpBackendExtension,
  McpUnauthorized,
  type McpBackendExtender,
} from "../src/contracts/mcp.ts";
import { CurrentOrganization } from "../src/contracts/organization.ts";
import { CurrentListedConnection } from "../src/contracts/skills.ts";
import { migrateAppAccountLinks } from "../src/implementation/app-account-schema.ts";
import { migrateGroups } from "../src/implementation/group-schema.ts";
import { dispatchHostedMcp, makeHostedMcp } from "../src/implementation/mcp-http.ts";
import { hostedMcpBackend } from "../src/implementation/mcp.ts";
import { migratePersonalAccounts } from "../src/implementation/personal-account-schema.ts";
import { hostedResourceLifecycle } from "../src/implementation/resource-lifecycle.ts";
import { migrateOrganizationRemovals } from "../src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../src/implementation/resource-schema.ts";
import { makeSharedReads, SharedListReads } from "../src/implementation/shared-reads.ts";

export type Slot = "none" | "one" | "many";
export interface ListedAppShape {
  readonly mine: Slot;
  readonly team: Slot;
  readonly own: ReadonlyArray<0 | 1>;
  readonly shared: ReadonlyArray<0 | 1>;
  readonly audience: "everyone" | "ada's group" | "another group" | "ada" | "ben";
  readonly skills: "served" | "packaged";
}
export type LoadedFrom = "the app" | "the kept copy" | "the package";
export interface Load {
  readonly app: number;
  readonly from: LoadedFrom;
  readonly used: string;
  readonly credentials: Readonly<Record<string, number>>;
  readonly began: number;
  ended: number;
}
export type Role = "member" | "admin" | "owner";
export type Grant =
  | "everything"
  | "revoked"
  | { readonly apps: ReadonlyArray<number>; readonly pinned: ReadonlyArray<0 | 1> };

const owner = OwnerId.make("organization:org_here");
const origin = "https://executor.example";
export const listedApp = (index: number) => AppId.make(`app_${index}`);
const numberOf = (app: string) => Number(app.slice("app_".length));
export const listedVersion = (index: number) => VersionId.make(`dpl_${index}`);
export const accountOf = (person: "ada" | "ben", index: number) =>
  AccountId.make(`acc_${person}_${index}`);

const requirement = (scope: "app" | "user", cardinality: Slot) => ({
  scope,
  provider: "prv_any",
  definition: { name: "Any", auth: { key: { type: "secrets", label: "Key", fields: {} } } },
  cardinality,
});

const hashWithinTheTurn = (algorithm: Digest.Algorithm, data: Uint8Array) =>
  Effect.sync(() => new Uint8Array(createHash(algorithm.name).update(data).digest()));
const digestWithinTheTurn = Layer.succeed(Digest.Digest, {
  digest: hashWithinTheTurn,
  digestHex: (algorithm, data) => Effect.map(hashWithinTheTurn(algorithm, data), Hex.encode),
});
const eventTurn = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void));
});

const digestsRunning = Effect.acquireRelease(
  Effect.sync(() => {
    const { subtle } = globalThis.crypto;
    const digest = subtle.digest.bind(subtle);
    const running = { count: 0 };
    Object.defineProperty(subtle, "digest", {
      configurable: true,
      value: (...input: Parameters<typeof digest>) => {
        running.count += 1;
        return digest(...input).finally(() => {
          running.count -= 1;
        });
      },
    });
    return running;
  }),
  () => Effect.sync(() => Reflect.deleteProperty(globalThis.crypto.subtle, "digest")),
);

export const outcome = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.match(work, {
    onSuccess: (answered) => ({ answered }),
    onFailure: (error) => ({
      refused: (JSON.parse(JSON.stringify(error)) as { _tag: string })._tag,
    }),
  });

export const makeStepClock = () => {
  let now = 0;
  const sleepers = new Set<{ readonly at: number; readonly wake: () => void }>();
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
    sleep: (duration) =>
      Effect.callback((resume) => {
        const sleeper = {
          at: now + Duration.toMillis(duration),
          wake: () => {
            sleepers.delete(sleeper);
            resume(Effect.void);
          },
        };
        sleepers.add(sleeper);
        return Effect.sync(() => {
          sleepers.delete(sleeper);
        });
      }),
  };
  return {
    clock,
    now: () => now,
    next: () => Math.min(...[...sleepers].map(({ at }) => at)),
    passTo: (at: number) => {
      if (!Number.isFinite(at)) return;
      now = Math.max(now, at);
      for (const sleeper of Array.from(sleepers)) if (sleeper.at <= now) sleeper.wake();
    },
  };
};

export type StepClock = ReturnType<typeof makeStepClock>;

export const roundTripMillis = 50;

export type Fault = "fails" | { readonly hangs: number; readonly stopping: number };
export interface Change<E = unknown, R = never> {
  readonly at: number;
  readonly make: Effect.Effect<unknown, E, R>;
}

interface HostOptions {
  readonly role?: Role;
  readonly time?: StepClock;
  readonly stored?: boolean;
}

export const skillListings = Effect.gen(function* () {
  const services = yield* Layer.build(
    Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, digestWithinTheTurn),
  );
  return yield* Effect.gen(function* () {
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
      yield* sql`insert into hosted_groups (id, organization_id, name)
        values (${`grp_${person}`}, 'org_here', ${`Group of ${person}`})`;
      yield* sql`insert into hosted_group_members values (${`grp_${person}`}, ${`mem_${person}`})`;
      for (const index of [0, 1]) {
        yield* sql`insert into executor_accounts
          (id, owner, provider, method, label, encrypted_credentials, created_at)
          values (${accountOf(person, index)}, ${owner}, 'prv_any', 'key', ${`${person} ${index}`},
            ''::bytea, now())`;
        yield* sql`insert into hosted_account_access
          (account_id, organization_id, kind, personal_user_id)
          values (${accountOf(person, index)}, 'org_here', 'personal', ${person})`;
      }
    }
    yield* migrateAppsHost;

    return (shapes: ReadonlyArray<ListedAppShape>, options: HostOptions = {}) =>
      Effect.gen(function* () {
        yield* sql`truncate executor_apps, executor_deployments cascade`;
        yield* sql`insert into hosted_group_members values ('grp_ada', 'mem_ada')
          on conflict do nothing`;
        yield* sql`update member set role = ${options.role ?? "member"} where id = 'mem_ada'`;
        yield* sql`update executor_accounts set credential_generation = 0`;
        const world = {
          grant: "everything" as Grant,
          role: options.role ?? ("member" as Role),
          evaluations: [] as Array<string>,
          loads: [] as Array<Load>,
          fault: (_statement: string, _position: number): Fault | undefined => undefined,
          evaluate: (_app: number): Effect.Effect<void> => Effect.void,
          recall: (_app: number): Effect.Effect<void> => Effect.void,
          readPackage: (_app: number): Effect.Effect<void> => Effect.void,
        };
        const now = () => options.time?.now() ?? 0;
        const loading = (
          from: LoadedFrom,
          app: number,
          load: Effect.Effect<void>,
          credentials: Load["credentials"] = {},
        ) =>
          Effect.suspend(() => {
            const used = Object.keys(credentials).join(" ");
            const loaded: Load = { app, from, used, credentials, began: now(), ended: Infinity };
            world.loads.push(loaded);
            return Effect.tap(load, () =>
              Effect.sync(() => {
                loaded.ended = now();
              }),
            );
          });
        const stored = memoryBlobStore();
        const blobs = {
          ...stored,
          get: (key: Parameters<typeof stored.get>[0]) => {
            const app = Number(/dpl_(\d+)/.exec(key)?.[1] ?? Number.NaN);
            return Effect.andThen(
              loading("the package", app, world.readPackage(app)),
              stored.get(key),
            );
          },
        };
        const link = (app: number, slot: "mine" | "team", person: "ada" | "ben", index: 0 | 1) =>
          sql`insert into hosted_app_account_links (app, requirement, subject, account, linked_by, created_at)
        values (${listedApp(app)}, ${slot}, ${slot === "mine" ? person : null},
          ${accountOf(person, index)}, ${person}, clock_timestamp())`;
        for (const [index, shape] of shapes.entries()) {
          const code = `code_${index}`;
          const accounts = {
            ...(shape.mine === "none" ? {} : { mine: requirement("user", shape.mine) }),
            ...(shape.team === "none" ? {} : { team: requirement("app", shape.team) }),
          };
          yield* sql`insert into executor_deployments
        (id, code, owner, build, requirements, created_at, file_count)
        values (${listedVersion(index)}, ${code}, ${owner}, ${`bld_${index}`}, ${JSON.stringify({
          accounts,
          ...(shape.skills === "served" ? { capabilities: { skills: true } } : {}),
        })}::json, now(), 1)`;
          if (shape.skills === "packaged")
            yield* writeVersionSource(blobs, listedVersion(index), [
              { path: "index.ts", content: "export default {};" },
              {
                path: "skills/guide/SKILL.md",
                content: `---\nname: guide\ndescription: packaged with app_${index}\n---\n`,
              },
            ] as never);
          yield* sql`insert into executor_apps (id, code, owner, name, slug, active_deployment, created_at)
        values (${listedApp(index)}, ${code}, ${owner}, ${`notes ${index}`}, ${`notes-${index}`},
          ${listedVersion(index)}, now())`;
          const grouped = shape.audience.endsWith("group");
          yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${listedApp(index)}, 'org_here', ${shape.audience === "ada" ? "ada" : "ben"},
          ${shape.audience === "everyone" ? "everyone" : grouped ? "groups" : "private"})`;
          if (grouped)
            yield* sql`insert into hosted_app_groups values ('org_here', ${listedApp(index)},
          ${shape.audience === "ada's group" ? "grp_ada" : "grp_ben"})`;
          for (const linked of shape.own) yield* link(index, "mine", "ada", linked);
          for (const linked of shape.shared) yield* link(index, "team", "ben", linked);
        }

        const memory = makeDeclarationCache(
          options.stored === true ? { ...declarationLimits, entries: 0 } : declarationLimits,
        );
        const kept = new Map<string, DurableEntry>();
        const makeSdk = Effect.gen(function* () {
          const lifecycle = yield* hostedResourceLifecycle;
          const made = yield* createExecutor({
            database: storage,
            credentials: {
              encrypt: () => Effect.die("unused"),
              decrypt: () => Effect.succeed(Redacted.make({})),
            },
            git: memoryRepositories(),
            markdown: markdownRefusals,
            blobs,
            runtime: runtimeAdapter({
              skills: (input: {
                readonly app: string;
                readonly accounts: Redacted.Redacted<unknown>;
              }) =>
                Effect.gen(function* () {
                  const accounts = JSON.stringify(Redacted.value(input.accounts));
                  const credentials = Object.fromEntries(
                    Array.from(
                      accounts.matchAll(/"id":"(acc_(?:ada|ben)_\d)".*?"generation":(\d+)/g),
                      ([, account, generation]) => [account, Number(generation)],
                    ),
                  );
                  const used = Object.keys(credentials).join(" ");
                  const app = numberOf(input.app);
                  world.evaluations.push(`${input.app} ${used}`.trim());
                  yield* loading("the app", app, world.evaluate(app), credentials);
                  const description = `${input.app} run with ${used === "" ? "nothing" : used}`;
                  return {
                    dynamic: false,
                    skills: [
                      {
                        name: "guide",
                        description,
                        files: [
                          {
                            path: "SKILL.md",
                            content: `---\nname: guide\ndescription: ${description}\n---\n`,
                          },
                        ],
                      },
                    ],
                  };
                }),
            } as never),
            hooks: lifecycle.hooks,
            cache: {
              memory,
              durable: {
                get: (app: string, key: string) =>
                  kept.has(key)
                    ? Effect.as(
                        loading("the kept copy", numberOf(app), world.recall(numberOf(app))),
                        kept.get(key),
                      )
                    : Effect.succeed(undefined),
                changed: () => Effect.succeed(undefined),
                set: (_app: string, key: string, entry: DurableEntry) =>
                  Effect.sync(() => kept.set(key, entry)),
              },
            },
          } as never);
          yield* lifecycle.attach(made);
          return yield* withAppsHost({
            migrate: Effect.void,
            startup: "request",
            sql,
            toolSearch: storage.toolSearch,
            markdown: markdownRefusals,
            start: () => Effect.die(new Error("Listing skills started the app host")),
            appUrl: () => Effect.succeed(origin),
          } as unknown as AppsHostOptions)(made);
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.provideContext(services));
        const sdks = new WeakMap<object, typeof makeSdk>();
        const requestSdk = Effect.gen(function* () {
          const scope = yield* Effect.scope;
          const known = sdks.get(scope);
          if (known !== undefined) return yield* known;
          const made = yield* Effect.cached(makeSdk);
          sdks.set(scope, made);
          return yield* made;
        }) as unknown as Effect.Effect<Executor>;

        let admitting: Parameters<McpBackendExtender>[1]["admit"] = () => Effect.void;
        const extension: McpBackendExtender = (backend, request) => {
          admitting = request.admit;
          let built: Record<string, unknown> | undefined;
          const gateway = Effect.suspend(() =>
            built !== undefined
              ? Effect.succeed(built)
              : Effect.map(request.executor, (executor) => {
                  built = appsHostBackend(executor, backend, {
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
                  }) as unknown as Record<string, unknown>;
                  return built;
                }),
          );
          const through =
            (name: string) =>
            (...args: ReadonlyArray<unknown>) =>
              Effect.flatMap(gateway, (extended) =>
                (extended[name] as (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown>)(
                  ...args,
                ),
              );
          return {
            ...backend,
            ...Object.fromEntries(
              ["listApps", "listAccounts", "bundleSkills"].map((name) => [name, through(name)]),
            ),
            nativeApps: appsHostNativeApps(gateway as never),
          } as typeof backend;
        };
        const provided = Context.make(HostedExecutor, requestSdk).pipe(
          Context.add(GroupDatabase, Effect.succeed(sql)),
          Context.add(McpBackendExtension, extension),
        );
        const access = (grant: Exclude<Grant, "revoked">) =>
          Schema.decodeUnknownSync(McpAccess)({
            userId: "ada",
            clientId: "client",
            access: { organization: "org_here", owner, role: world.role },
            grant: {
              id: "grant",
              target: { kind: "mcp", mode: "model", toolMode: "legacy" },
              policy:
                grant === "everything"
                  ? { kind: "all" }
                  : {
                      kind: "tools",
                      approval: "client",
                      apps: grant.apps.map((app) => ({
                        app: listedApp(app),
                        tools: { kind: "all" },
                        ...(grant.pinned.length === 0
                          ? {}
                          : {
                              targets: [
                                { kind: "app" },
                                ...grant.pinned.map((index) => ({
                                  kind: "account",
                                  id: accountOf("ada", index),
                                })),
                              ],
                            }),
                      })),
                    },
            },
          });

        const connection = Effect.suspend(() =>
          world.grant === "revoked"
            ? Effect.fail(new McpUnauthorized())
            : Effect.succeed(access(world.grant)),
        );
        const statements: Array<string> = [];
        const listings: Array<ReadonlyMap<string, unknown>> = [];
        const executing = new Set<string>();
        const digests = yield* digestsRunning;
        const pool = yield* Semaphore.make(4);
        const roundTrip = (fault: Fault | undefined) =>
          options.time === undefined
            ? Effect.void
            : pool.withPermits(1)(
                typeof fault === "object"
                  ? Effect.sleep(roundTripMillis + fault.hangs).pipe(
                      Effect.onInterrupt(() => Effect.sleep(fault.stopping)),
                    )
                  : Effect.sleep(roundTripMillis),
              );
        const tracer = Tracer.make({
          span: (made) => {
            const span = new Tracer.NativeSpan(made);
            const end = span.end.bind(span);
            span.end = (at, exit) => {
              executing.delete(span.spanId);
              if (made.name === "mcp.skills.extension.list") listings.push(span.attributes);
              end(at, exit);
            };
            return span;
          },
        });
        const observed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          work.pipe(
            Effect.provideService(Statement.CurrentTransformer, (statement, _sql, _fiber, span) =>
              Effect.gen(function* () {
                const [text] = statement.compile();
                const fault = world.fault(text, statements.push(text) - 1);
                yield* roundTrip(fault);
                executing.add(span.spanId);
                return fault === "fails" ? sql`select * from a_table_that_is_not_there` : statement;
              }),
            ),
            Effect.withTracer(tracer),
          );

        const quiet = Effect.gen(function* () {
          let still = 0;
          while (still < 40) {
            const before = statements.length + world.evaluations.length;
            yield* eventTurn;
            const idle =
              executing.size === 0 &&
              digests.count === 0 &&
              statements.length + world.evaluations.length === before;
            still = idle ? still + 1 : 0;
          }
        });

        const timed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          options.time === undefined
            ? work
            : Effect.provideService(work, Clock.Clock, options.time.clock);
        const handler = yield* makeHostedMcp(true).pipe(
          Effect.provide(HttpServer.layerServices),
          timed,
        );
        const reads = makeSharedReads();
        const connect = Effect.gen(function* () {
          let session: string | undefined;
          let sent = 0;
          const send = (method: string, params: object, notification = false) =>
            Effect.gen(function* () {
              const answer = HttpEffect.toWebHandlerWith<
                never,
                HttpServerRequest.HttpServerRequest | Scope.Scope
              >(yield* Effect.context<never>())(
                Effect.suspend(() =>
                  Effect.flatMap(connection, (allowed) =>
                    dispatchHostedMcp(allowed, { mode: "model" }, handler.http, true),
                  ),
                ).pipe(
                  Effect.provideContext(provided),
                  Effect.provideService(SharedListReads, reads),
                  Effect.provideService(CurrentUserId, "ada"),
                  Effect.provideService(McpAuthentication, {
                    origin,
                    authenticate: () =>
                      Effect.flatMap(Effect.exit(connection), (answer) =>
                        sql`select 'token check'`.pipe(
                          Effect.mapError(() => new AuthenticationUnavailable()),
                          Effect.andThen(answer),
                        ),
                      ),
                  } as never),
                  observed,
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
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      method,
                      params,
                      ...(notification ? {} : { id: ++sent }),
                    }),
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
          yield* send("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "0" },
          });
          yield* send("notifications/initialized", {}, true);
          return Effect.map(send("skills/list", {}), (result): ReadonlyArray<string> =>
            (
              (result?.skills ?? []) as ReadonlyArray<{
                readonly frontmatter: { readonly description: string };
              }>
            ).map((skill) => skill.frontmatter.description),
          );
        });
        const backend = (grant: Exclude<Grant, "revoked">) => {
          const allowed = access(grant);
          return hostedMcpBackend.pipe(
            Effect.provideContext(
              Context.make(CurrentOrganization, allowed.access).pipe(
                Context.add(CurrentPolicy, grantAuthorization(allowed.grant.policy)),
                Context.add(CurrentUserId, "ada"),
                Context.merge(provided),
              ),
            ),
          );
        };
        const admits = (app: number, unchanged: boolean) =>
          Effect.gen(function* () {
            yield* backend("everything");
            const unchangedNow = Effect.succeed(unchanged);
            return yield* outcome(
              Effect.provideService(admitting(listedApp(app)), CurrentListedConnection, {
                unchangedNow,
                unchangedLately: unchangedNow,
              }),
            );
          });
        const passTime = <A, E, R, E2 = never, R2 = never>(
          work: Effect.Effect<A, E, R>,
          changes: ReadonlyArray<Change<E2, R2>> = [],
        ) =>
          Effect.gen(function* () {
            const { time } = options;
            if (time === undefined) return yield* work;
            const due = changes
              .map((change) => ({ ...change, at: time.now() + change.at }))
              .toSorted((left, right) => left.at - right.at);
            const fiber = yield* Effect.forkChild(timed(work));
            while (fiber.pollUnsafe() === undefined) {
              yield* quiet;
              if (fiber.pollUnsafe() !== undefined) break;
              const [change] = due;
              if (change === undefined || change.at > time.next()) time.passTo(time.next());
              else {
                time.passTo(change.at);
                yield* change.make;
                due.shift();
              }
            }
            return yield* Fiber.join(fiber);
          });
        const counted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            const before = statements.length;
            const value = yield* passTime(work);
            yield* quiet;
            return { value, statements: statements.slice(before) };
          });
        const overlapping = (count: number, apart: number) =>
          Effect.gen(function* () {
            const sessions = yield* passTime(
              Effect.forEach(Array.from({ length: count }), () => connect),
            );
            return yield* passTime(
              Effect.forEach(
                sessions,
                (list, index) =>
                  Effect.gen(function* () {
                    yield* Effect.sleep(1 + index * apart);
                    const started = yield* Clock.currentTimeMillis;
                    const skills = yield* list;
                    return { skills, took: (yield* Clock.currentTimeMillis) - started };
                  }),
                { concurrency: "unbounded" },
              ),
            );
          });
        const whileLoading = <E, R>(input: {
          readonly list: Effect.Success<typeof connect>;
          readonly app: number;
          readonly from: LoadedFrom;
          readonly change: Effect.Effect<unknown, E, R>;
          readonly later?: Effect.Success<typeof connect>;
        }) =>
          Effect.gen(function* () {
            const loading = yield* Deferred.make<void>();
            const answer = yield* Deferred.make<void>();
            let first = true;
            const held = (app: number) =>
              Effect.suspend(() => {
                if (app !== input.app || !first) return Effect.void;
                first = false;
                return Effect.andThen(Deferred.succeed(loading, undefined), Deferred.await(answer));
              });
            if (input.from === "the kept copy") world.recall = held;
            else if (input.from === "the package") world.readPackage = held;
            else {
              kept.clear();
              world.evaluate = held;
            }
            const running = yield* Effect.forkChild(input.list);
            yield* Deferred.await(loading);
            yield* input.change;
            const later = yield* Effect.forkChild(input.later ?? Effect.succeed([]));
            yield* quiet;
            yield* Deferred.succeed(answer, undefined);
            return { running: yield* Fiber.join(running), later: yield* Fiber.join(later) };
          });
        return {
          world,
          statements,
          listings,
          quiet,
          overlapping,
          whileLoading,
          slowApps: (count: number, millis: number) => {
            world.evaluate = (app) => (app < count ? Effect.sleep(millis) : Effect.void);
          },
          connect,
          backend,
          admits,
          counted,
          passTime,
          relink: (app: number, slot: "mine" | "team", from: 0 | 1, to: 0 | 1) => {
            const person = slot === "mine" ? "ada" : "ben";
            return sql`update hosted_app_account_links set account = ${accountOf(person, to)}
          where app = ${listedApp(app)} and requirement = ${slot}
            and account = ${accountOf(person, from)}`;
          },
          withdraw: (app: number) =>
            sql`update hosted_app_access set audience = 'private', creator_id = 'ben'
          where id = ${listedApp(app)}`,
          share: (app: number) =>
            sql`update hosted_app_access set audience = 'everyone' where id = ${listedApp(app)}`,
          link,
          unlink: (app: number, slot: "mine" | "team") =>
            sql`delete from hosted_app_account_links
          where app = ${listedApp(app)} and requirement = ${slot}`,
          changeRole: (role: Role) =>
            Effect.andThen(
              sql`update member set role = ${role} where id = 'mem_ada'`,
              Effect.sync(() => {
                world.role = role;
              }),
            ),
          replaceCredentials: (person: "ada" | "ben", index: 0 | 1) =>
            sql`update executor_accounts set credential_generation = credential_generation + 1
          where id = ${accountOf(person, index)}`,
          leaveGroup: sql`delete from hosted_group_members where group_id = 'grp_ada'`,
        };
      });
  }).pipe(Effect.provide(services));
});
