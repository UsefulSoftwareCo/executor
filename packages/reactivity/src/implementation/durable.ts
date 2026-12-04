import { Clock, Context, Effect, Option, Schema, Semaphore, type Result } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import {
  CoordinatorError,
  type DurableCoordinator,
  type DurableHost,
  type DurableQueryResult,
  type HibernatingSocket,
  type LiveQueryError,
  type LiveQueryResolver,
} from "../contracts/durable.ts";
import { SubscriptionDescriptor } from "../contracts/store.ts";

const Attachment = Schema.Struct({
  descriptor: SubscriptionDescriptor,
  revision: Schema.Number,
  tables: Schema.Array(Schema.String),
});
type Attachment = Schema.Schema.Type<typeof Attachment>;
const Revision = Schema.Struct({ revision: Schema.Number });
const TableVersion = Schema.Struct({ table_key: Schema.String, revision: Schema.Number });
const PendingWrites = Context.Reference<ReadonlyMap<symbol, Set<string>>>(
  "executor/reactivity/DurableWrites",
  {
    defaultValue: () => new Map(),
  },
);

export const makeDurableCoordinator = (options: {
  readonly namespace: string;
  readonly sql: SqlClient;
  readonly host: DurableHost;
  readonly resolve: LiveQueryResolver;
}): Effect.Effect<DurableCoordinator, CoordinatorError> =>
  Effect.gen(function* () {
    const { sql, host } = options;
    const gate = yield* Semaphore.make(1);
    const identity = Symbol(options.namespace);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`CREATE TABLE IF NOT EXISTS executor_live_revision (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), revision INTEGER NOT NULL)`;
          yield* sql`INSERT OR IGNORE INTO executor_live_revision (singleton, revision) VALUES (1, 0)`;
          yield* sql`CREATE TABLE IF NOT EXISTS executor_live_tables (table_key TEXT PRIMARY KEY, revision INTEGER NOT NULL)`;
        }),
      )
      .pipe(Effect.mapError(() => new CoordinatorError({ operation: "initialize" })));

    const arm = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      yield* Effect.tryPromise({
        try: () => host.setAlarm(now + 1_000),
        catch: () => new CoordinatorError({ operation: "alarm" }),
      });
    });
    const socketEffect = (run: () => void) =>
      Effect.try({ try: run, catch: () => new CoordinatorError({ operation: "socket" }) });
    const close = (socket: HibernatingSocket, code: number, reason: string) =>
      socketEffect(() => socket.close(code, reason)).pipe(Effect.catch(() => Effect.void));
    const readRevision = sql`SELECT revision FROM executor_live_revision WHERE singleton = 1`.pipe(
      Effect.flatMap((rows) => Schema.decodeUnknownEffect(Revision)(rows[0])),
      Effect.map((row) => row.revision),
      Effect.mapError(() => new CoordinatorError({ operation: "read" })),
    );

    const descriptorKey = (descriptor: SubscriptionDescriptor) => JSON.stringify(descriptor);

    const deliver = (
      socket: HibernatingSocket,
      attachment: Attachment,
      revision: number,
      result: Result.Result<DurableQueryResult, LiveQueryError>,
    ): Effect.Effect<void, CoordinatorError> =>
      Effect.gen(function* () {
        if (result._tag === "Failure") {
          yield* socketEffect(() =>
            socket.send(JSON.stringify({ type: "error", code: result.failure.code })),
          );
          yield* close(
            socket,
            result.failure.code === "unauthorized" ? 1008 : 1011,
            "Subscription ended",
          );
          return;
        }
        yield* socketEffect(() =>
          socket.send(JSON.stringify({ type: "snapshot", revision, value: result.success.value })),
        );
        yield* socketEffect(() =>
          socket.serializeAttachment({ ...attachment, revision, tables: result.success.tables }),
        );
      });

    const drainLocked = Effect.gen(function* () {
      const revision = yield* readRevision;
      const rows = yield* sql`SELECT table_key, revision FROM executor_live_tables`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(TableVersion))),
        Effect.mapError(() => new CoordinatorError({ operation: "read" })),
      );
      const tableVersions = new Map(rows.map((row) => [row.table_key, row.revision]));
      const sockets = yield* Effect.try({
        try: () => host.getWebSockets(),
        catch: () => new CoordinatorError({ operation: "socket" }),
      });
      let retry = false;
      const pending = new Map<
        string,
        {
          readonly descriptor: SubscriptionDescriptor;
          readonly targets: Array<{
            readonly socket: HibernatingSocket;
            readonly attachment: Attachment;
          }>;
        }
      >();
      for (const socket of sockets) {
        const inspected = yield* Effect.gen(function* () {
          const raw = yield* Effect.try({
            try: () => socket.deserializeAttachment(),
            catch: () => new CoordinatorError({ operation: "socket" }),
          });
          const attachment = yield* Schema.decodeUnknownEffect(Attachment)(raw).pipe(
            Effect.mapError(() => new CoordinatorError({ operation: "socket" })),
          );
          if (attachment.descriptor.namespace !== options.namespace) {
            yield* close(socket, 1008, "Invalid subscription");
            return;
          }
          if (attachment.revision === revision) return;
          const changed =
            attachment.revision < 0 ||
            attachment.tables.some(
              (table) => (tableVersions.get(table) ?? 0) > attachment.revision,
            );
          if (!changed) {
            yield* socketEffect(() => socket.serializeAttachment({ ...attachment, revision }));
            return;
          }
          const key = descriptorKey(attachment.descriptor);
          const group = pending.get(key);
          if (group === undefined) {
            pending.set(key, {
              descriptor: attachment.descriptor,
              targets: [{ socket, attachment }],
            });
          } else {
            group.targets.push({ socket, attachment });
          }
        }).pipe(Effect.result);
        if (inspected._tag === "Failure") retry = true;
      }
      const groups = [...pending.values()];
      const outcomes = yield* Effect.forEach(
        groups,
        (group) => options.resolve(group.descriptor).pipe(Effect.result),
        { concurrency: "unbounded" },
      );
      for (let index = 0; index < groups.length; index++) {
        const group = groups[index]!;
        const outcome = outcomes[index]!;
        for (const target of group.targets) {
          const delivered = yield* deliver(
            target.socket,
            target.attachment,
            revision,
            outcome,
          ).pipe(Effect.result);
          if (delivered._tag === "Failure") retry = true;
        }
      }
      if (retry) yield* arm;
      else
        yield* Effect.tryPromise({
          try: () => host.deleteAlarm(),
          catch: () => new CoordinatorError({ operation: "alarm" }),
        });
    });

    const recover = gate.withPermits(1)(
      Effect.gen(function* () {
        yield* arm;
        yield* drainLocked;
      }),
    );
    const socketBehind = (revision: number) =>
      Effect.gen(function* () {
        const sockets = yield* Effect.try({
          try: () => host.getWebSockets(),
          catch: () => new CoordinatorError({ operation: "socket" }),
        });
        for (const socket of sockets) {
          const attachment = yield* Effect.try({
            try: () => socket.deserializeAttachment(),
            catch: () => new CoordinatorError({ operation: "socket" }),
          }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Attachment)), Effect.option);
          if (Option.isNone(attachment) || attachment.value.revision !== revision) return true;
        }
        return false;
      });
    const subscribe: DurableCoordinator["subscribe"] = (socket, descriptor) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          if (descriptor.namespace !== options.namespace) {
            yield* close(socket, 1008, "Invalid subscription");
            return;
          }
          yield* arm;
          const revision = yield* readRevision;
          const attachment: Attachment = { descriptor, revision: -1, tables: [] };
          yield* socketEffect(() => socket.serializeAttachment(attachment));
          const result = yield* options.resolve(descriptor).pipe(Effect.result);
          const delivered = yield* deliver(socket, attachment, revision, result).pipe(
            Effect.result,
          );
          if (delivered._tag === "Success" && !(yield* socketBehind(revision)))
            yield* Effect.tryPromise({
              try: () => host.deleteAlarm(),
              catch: () => new CoordinatorError({ operation: "alarm" }),
            });
        }),
      );

    const mutate: DurableCoordinator["mutate"] = (tables, effect) =>
      Effect.flatMap(PendingWrites, (parent) => {
        const enclosing = parent.get(identity);
        const collected = new Set(tables);
        const work = Effect.provideService(
          Effect.interruptible(effect),
          PendingWrites,
          new Map(parent).set(identity, collected),
        );
        if (enclosing !== undefined) {
          return Effect.uninterruptible(
            sql.withTransaction(work).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  for (const table of collected) enclosing.add(table);
                }),
              ),
              Effect.catchTag("SqlError", () =>
                Effect.fail(new CoordinatorError({ operation: "commit" })),
              ),
            ),
          );
        }
        return gate.withPermits(1)(
          Effect.uninterruptible(
            Effect.gen(function* () {
              yield* arm;
              const value = yield* sql
                .withTransaction(
                  Effect.gen(function* () {
                    const value = yield* work;
                    if (collected.size !== 0) {
                      yield* sql`UPDATE executor_live_revision SET revision = revision + 1 WHERE singleton = 1`;
                      const revision = yield* readRevision;
                      for (const table of collected) {
                        yield* sql`INSERT INTO executor_live_tables (table_key, revision) VALUES (${table}, ${revision}) ON CONFLICT(table_key) DO UPDATE SET revision = excluded.revision`;
                      }
                    }
                    return value;
                  }),
                )
                .pipe(
                  Effect.catchTag("SqlError", () =>
                    Effect.fail(new CoordinatorError({ operation: "commit" })),
                  ),
                );
              yield* drainLocked.pipe(Effect.catch(() => Effect.void));
              return value;
            }),
          ),
        );
      });

    return { subscribe, mutate, recover };
  });
