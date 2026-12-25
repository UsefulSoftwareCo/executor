import { DatabaseSync } from "node:sqlite";
import { CacheReply, type CacheCommand } from "@executor-js/app-cache/contracts";
import { Clock, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { makeFacetSupervisor } from "../src/cloudflare.ts";

const Kept = Schema.Struct({ at: Schema.Number, body: Schema.Uint8Array });
const Written = Schema.Struct({ kept: Schema.Boolean });
const Changed = Schema.Struct({ changed: Schema.NullOr(Schema.Number) });
const Value = Schema.Struct({
  key: Schema.String,
  value: Schema.fromJsonString(Schema.Json),
  version: Schema.String,
  until: Schema.Number,
});

const databaseStorage = (db: DatabaseSync) => ({
  sql: {
    exec: (query: string, ...bindings: (string | number | null | ArrayBuffer)[]) => {
      const rows = db
        .prepare(query)
        .all(
          ...bindings.map((value) =>
            value instanceof ArrayBuffer ? new Uint8Array(value) : value,
          ),
        )
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([column, value]) => [
              column,
              value instanceof Uint8Array ? Uint8Array.from(value).buffer : value,
            ]),
          ),
        );
      return { toArray: () => rows, one: () => rows[0] };
    },
  },
  transactionSync: <A>(work: () => A) => {
    db.exec("BEGIN");
    try {
      const value = work();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
});

const dateFollowsTestClock = Effect.gen(function* () {
  const clock = yield* Clock.Clock;
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const real = globalThis.Date;
      globalThis.Date = new Proxy(real, {
        get: (target, property, receiver) =>
          property === "now"
            ? () => clock.currentTimeMillisUnsafe()
            : Reflect.get(target, property, receiver),
      });
      return real;
    }),
    (real) =>
      Effect.sync(() => {
        globalThis.Date = real;
      }),
  );
});

export const nodeSupervisor = Effect.gen(function* () {
  yield* TestClock.setTime(Date.UTC(2026, 0, 1));
  yield* dateFollowsTestClock;
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (db) => Effect.sync(() => db.close()),
  );
  const supervisor = yield* makeFacetSupervisor(
    { storage: databaseStorage(db) } as never,
    {} as never,
    () => ({}) as never,
    () => true,
  );
  const cache = (command: CacheCommand) =>
    supervisor.cache("test", command).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(CacheReply)),
      Effect.flatMap((reply) =>
        reply.ok ? Effect.succeed(reply.value) : Effect.fail(reply.error),
      ),
    );
  yield* cache({ operation: "read", keys: [] });
  return {
    pass: (millis: number) => TestClock.adjust(millis),
    cache,
    keepList: (key: string, at: number, name = "list") =>
      supervisor
        .evaluated({
          operation: "write",
          key,
          at,
          until: at + 365 * 24 * 60 * 60_000,
          body: new TextEncoder().encode(name),
        })
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Written)),
          Effect.map(({ kept }) => kept),
        ),
    keptList: (key: string) =>
      supervisor
        .evaluated({ operation: "read", key })
        .pipe(
          Effect.map((reply) =>
            Schema.is(Kept)(reply)
              ? { at: reply.at, name: new TextDecoder().decode(reply.body) }
              : undefined,
          ),
        ),
    changed: supervisor.evaluated({ operation: "changed" }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Changed)),
      Effect.map(({ changed }) => changed),
    ),
    values: () =>
      db
        .prepare(
          "SELECT key, value, version, max(stale, lease_until) AS until FROM executor_cache WHERE value IS NOT NULL",
        )
        .all()
        .map((row) => Schema.decodeUnknownSync(Value)(row)),
  };
});
