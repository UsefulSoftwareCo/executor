import { AppId, OwnerId, type ResourceLifecycle } from "@executor-js/sdk/core";
import { Clock, Deferred, Effect, Exit, Fiber, Layer, Redacted } from "effect";
import { SqlClient, type Statement } from "effect/sql";
import { TestClock } from "effect/testing";
import { WorkflowRunId } from "apps/contracts";
import { aesGcmCredentials } from "../../../../packages/sdk/src/implementation/credentials.ts";
import { hostCrypto } from "../../../../packages/sdk/src/implementation/host-crypto.ts";
import { makeWorkflowRuns } from "../../../../packages/sdk/src/implementation/workflows.ts";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundCrypto,
  openBackgroundStorage,
  versionOf,
} from "../../../../packages/sdk/testing/background-apps.ts";
import { scratchPostgres } from "../../cloud/testing/scratch-postgres.ts";

const owner = OwnerId.make("org_here");
const commitLock = 1;
const beforeDeadlocksEnd = "'300ms'";

export const workflowStarts = Effect.gen(function* () {
  const services = yield* Layer.build(Layer.merge(scratchPostgres, backgroundCrypto));
  const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(services));
  const storage = yield* openBackgroundStorage.pipe(Effect.provide(services));
  let midway = { reached: Deferred.makeUnsafe<void>(), go: Deferred.makeUnsafe<void>() };
  const stop = () =>
    Effect.suspend(() =>
      Deferred.succeed(midway.reached, undefined).pipe(Effect.andThen(Deferred.await(midway.go))),
    );
  const host = yield* backgroundApps({
    owner,
    storage,
    hooks: {
      appRemoving: stop,
      accountRemoving: stop,
      appVersionActivating: stop,
    } as Partial<ResourceLifecycle> as ResourceLifecycle,
  }).pipe(Effect.provide(services));
  const { runs } = makeWorkflowRuns(
    storage,
    {
      workflow: ({ command }: { readonly command: { readonly input: unknown } }) =>
        Effect.succeed(command.input),
    } as never,
    () => Effect.succeed([() => ({})] as never),
    yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto),
    yield* hostCrypto.pipe(Effect.provide(services)),
    { hostApi: () => undefined } as never,
    {
      start: () => Effect.void,
      status: () => Effect.succeed({ status: "queued" }),
      terminate: () => Effect.void,
    },
  );
  yield* sql`create function stop_at_commit() returns trigger language plpgsql as
    $$ begin perform pg_advisory_xact_lock_shared(${sql.literal(String(commitLock))}); return null; end $$`;
  yield* sql`create constraint trigger stop_at_commit after insert on executor_workflow_runs
    deferrable initially deferred for each row execute function stop_at_commit()`;

  const waiting = sql<{ readonly all: number; readonly commits: number }>`
    select count(*)::int as "all",
      count(*) filter (where locktype = 'advisory' and classid = 0 and objid = ${commitLock})::int
        as commits
    from pg_locks where not granted`.pipe(Effect.map(([row]) => row));
  const endedOrWaiting = (work: Fiber.Fiber<unknown, unknown>, waiters: number) =>
    Effect.gen(function* () {
      while (work.pollUnsafe() === undefined && ((yield* waiting)?.all ?? 0) < waiters)
        yield* TestClock.withLive(Effect.sleep("2 millis"));
    });
  const outcome = (work: Fiber.Fiber<unknown, unknown>) =>
    Fiber.await(work).pipe(
      Effect.map((exit) =>
        Exit.match(exit, {
          onSuccess: () => "done",
          onFailure: (cause) => {
            const [reason] = cause.reasons;
            const error = reason?._tag === "Fail" ? reason.error : reason;
            const { _tag, reason: why } = error as { readonly _tag: string; reason?: string };
            return why === undefined ? _tag : `${_tag}: ${why}`;
          },
        }),
      ),
    );
  const whileNoStartCommits = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const go = yield* Deferred.make<void>();
      const held = yield* Deferred.make<void>();
      const holder = yield* sql
        .withTransaction(
          sql`select pg_advisory_xact_lock(${sql.literal(String(commitLock))})`.pipe(
            Effect.andThen(Deferred.succeed(held, undefined)),
            Effect.andThen(Deferred.await(go)),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(held);
      const value = yield* work;
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(holder);
      return value;
    });

  const start = (key: string) =>
    runs.start({
      app: backgroundApp,
      accounts: { app: { team: [accountOf("desk")] } },
      workflow: "nightly",
      input: {},
      key,
    });
  const older = (change: Statement.Statement<unknown>) =>
    sql.withTransaction(
      sql`update executor_apps set code = code where id = ${backgroundApp}`.pipe(
        Effect.andThen(stop()),
        Effect.andThen(sql`set local lock_timeout = ${sql.literal(beforeDeadlocksEnd)}`),
        Effect.andThen(change),
      ),
    );
  const changes = {
    "remove app": host.executor.apps.remove({ app: backgroundApp, owner }),
    "remove account": host.executor.accounts.remove({ account: accountOf("desk"), owner }),
    activate: Effect.suspend(() =>
      host.executor.apps.activate({
        app: backgroundApp,
        owner,
        version: versionOf(backgroundApp, "inactive"),
      }),
    ),
    "activate back": Effect.suspend(() =>
      host.executor.apps.activate({
        app: backgroundApp,
        owner,
        version: versionOf(backgroundApp, "active"),
      }),
    ),
    "older server: activate": older(
      sql`update executor_apps set active_deployment = ${versionOf(backgroundApp, "inactive")}
        where id = ${backgroundApp}`,
    ),
    "older server: start b": older(
      sql`update executor_workflow_runs set start_key = 'b' where start_key = 'a'`,
    ),
  };
  type Change = keyof typeof changes;
  const saved = (key: string) =>
    sql<{
      readonly id: string;
    }>`select id from executor_workflow_runs where start_key = ${key}`.pipe(
      Effect.map((rows) => rows.length),
    );

  return {
    connect: host.connect("desk"),
    end: (key: string) =>
      sql<{
        readonly id: string;
      }>`select id from executor_workflow_runs where start_key = ${key}`.pipe(
        Effect.flatMap(
          Effect.forEach(({ id }) =>
            runs.terminate({ app: AppId.make(backgroundApp), run: WorkflowRunId.make(id) }),
          ),
        ),
      ),
    startFirst: (change: Change, key: string) =>
      Effect.gen(function* () {
        midway = { reached: Deferred.makeUnsafe(), go: Deferred.makeUnsafe() };
        yield* Deferred.succeed(midway.go, undefined);
        const [starting, changing] = yield* whileNoStartCommits(
          Effect.gen(function* () {
            const starting = yield* Effect.forkChild(start(key));
            yield* endedOrWaiting(starting, 1);
            const changing = yield* Effect.forkChild(changes[change] as Effect.Effect<unknown>);
            yield* endedOrWaiting(changing, 2);
            return [starting, changing] as const;
          }),
        );
        return {
          start: yield* outcome(starting),
          change: yield* outcome(changing),
          saved: yield* saved(key),
        };
      }),
    changeFirst: (change: Change, key: string) =>
      Effect.gen(function* () {
        midway = { reached: Deferred.makeUnsafe(), go: Deferred.makeUnsafe() };
        const changing = yield* Effect.forkChild(changes[change] as Effect.Effect<unknown>);
        yield* Effect.raceFirst(Deferred.await(midway.reached), Fiber.await(changing));
        const starting = yield* Effect.forkChild(start(key));
        yield* endedOrWaiting(starting, 1);
        yield* Deferred.succeed(midway.go, undefined);
        return {
          start: yield* outcome(starting),
          change: yield* outcome(changing),
          saved: yield* saved(key),
        };
      }),
    startsNeverPause: (change: Change, keys: readonly [string, string], endOfSecond: boolean) =>
      Effect.gen(function* () {
        midway = { reached: Deferred.makeUnsafe(), go: Deferred.makeUnsafe() };
        yield* Deferred.succeed(midway.go, undefined);
        const [first, changing, second] = yield* whileNoStartCommits(
          Effect.gen(function* () {
            const first = yield* Effect.forkChild(start(keys[0]));
            yield* endedOrWaiting(first, 1);
            const changing = yield* Effect.forkChild(changes[change] as Effect.Effect<unknown>);
            yield* endedOrWaiting(changing, 2);
            if (endOfSecond) {
              const now = yield* Clock.currentTimeMillis;
              yield* TestClock.setTime(now - (now % 1000) + 990);
            }
            const second = yield* Effect.forkChild(start(keys[1]));
            yield* endOfSecond
              ? TestClock.withLive(Effect.sleep("300 millis"))
              : endedOrWaiting(second, 3);
            return [first, changing, second] as const;
          }),
        );
        const changed = yield* outcome(changing);
        yield* TestClock.adjust("10 millis");
        return { change: changed, starts: [yield* outcome(first), yield* outcome(second)] };
      }),
    together: (keys: readonly [string, string]) =>
      Effect.gen(function* () {
        const { starting, stopped } = yield* whileNoStartCommits(
          Effect.gen(function* () {
            const starting = [];
            for (const [index, key] of keys.entries()) {
              const work = yield* Effect.forkChild(start(key));
              yield* endedOrWaiting(work, index + 1);
              starting.push(work);
            }
            return { starting, stopped: (yield* waiting)?.commits };
          }),
        );
        const starts = yield* Effect.forEach(starting, outcome);
        const ids = yield* Effect.forEach(starting, (work) =>
          Fiber.await(work).pipe(Effect.map(Exit.map((run) => run.id))),
        );
        const runs = new Set(ids.filter(Exit.isSuccess).map((exit) => exit.value)).size;
        return { atCommit: stopped, starts, runs };
      }),
  };
});
