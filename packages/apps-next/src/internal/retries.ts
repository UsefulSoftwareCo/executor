/**
 * A record of entity requests that failed with a defect and that Effect will
 * run again, so the app can go idle in between and a new copy of it behaves
 * like one that was never stopped.
 *
 * Effect retries a request that dies (a scheduled job whose body fails, for
 * one) by restarting its entity after `min(exponential(500 ms, 1.5), 10 s)`, a
 * delay it keeps only in memory. While it restarts, the entity takes nothing
 * else from its mailbox. This record keeps that in the app's database:
 *
 * - the failed request's delay, so it is not due work, its retry time is the
 *   next wake, and a new copy waits it out instead of running it at once;
 * - the attempt count, so a new copy's restart delay continues Effect's
 *   backoff instead of starting it over (`restartPolicy`);
 * - that the entity is busy, so its other requests (a job's next slot) wait
 *   behind the failed one, as they do in its mailbox.
 *
 * What Effect does is not changed: the delays are its own, read back.
 */
import { Cause, Duration, Effect, Exit, Option, Schedule } from "effect";
import { Entity } from "effect/cluster";
import type { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";

const TABLE = "apps_retry_delays";

/**
 * The SQL condition, on a record `r`, that its request is still waiting: a request that was
 * cancelled, or ended some other way, leaves its record behind and must not hold anything.
 */
const LIVE = `EXISTS (SELECT 1 FROM cluster_messages m WHERE m.request_id = CAST(r.request_id AS INTEGER) AND m.processed = 0)`;

/** Effect's default entity restart delay after `attempts` failures in a row. */
export const delayAfter = (attempts: number): number =>
  Math.min(500 * 1.5 ** Math.max(0, attempts - 1), 10_000);

export const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${TABLE} (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, request_id TEXT NOT NULL, attempts INTEGER NOT NULL, retry_at INTEGER NOT NULL, PRIMARY KEY (entity_type, entity_id, request_id))`;

/**
 * The SQL condition, on `cluster_messages`, for a message that is not due because of a failure:
 * its own delay has not run out (`?`, now), or it waits behind its entity's failed request.
 */
export const retryingWhere = `EXISTS (SELECT 1 FROM ${TABLE} r WHERE r.entity_type = cluster_messages.entity_type AND r.entity_id = cluster_messages.entity_id AND ${LIVE} AND (r.retry_at > ? OR r.request_id <> CAST(cluster_messages.request_id AS TEXT)))`;

/** The earliest pending retry after `?` (now), in epoch milliseconds, as one SQL query. */
export const nextRetryQuery = `SELECT min(r.retry_at) AS at FROM ${TABLE} r WHERE r.retry_at > ? AND ${LIVE}`;

const addressKey = (type: string, id: string) => `${type}\u0000${id}`;
const requestKey = (type: string, id: string, request: string) =>
  `${type}\u0000${id}\u0000${request}`;

/** The record, for one runner (one `wake()`), over that invocation's database. */
export interface Retries {
  readonly ensureTable: Effect.Effect<void, SqlError>;
  /**
   * Why each stored request must not be delivered now, if it must not, in order:
   * - `here`: it failed in this runner, which runs it again itself;
   * - `later`: it failed and its delay has not run out, or it waits behind its entity's failed
   *   request. A later read must see it again, so its claim is released.
   * One read of the record, however many requests.
   */
  readonly holds: (
    requests: ReadonlyArray<{
      readonly type: string;
      readonly id: string;
      readonly request: string;
    }>,
    now: number,
  ) => Effect.Effect<Array<"here" | "later" | undefined>, SqlError>;
  /**
   * Wrap an entity's handlers so each request's outcome is recorded: a defect counts an attempt,
   * anything but an interruption clears the record.
   */
  readonly observe: (
    entityType: string,
    entityId: string,
    handlers: Record<string, unknown>,
  ) => Record<string, unknown>;
  /**
   * Effect's entity restart policy, continued from the record instead of from the start: the
   * delay before restarting an entity after a defect is what is left of the delay this runner
   * just recorded for that entity's address (whose attempt count carries over from earlier
   * runners), so a new runner does not retry sooner than one left running would, and two
   * addresses of one type keep their own backoff. With none (a handler that failed to build), it
   * is Effect's own delay for that attempt. Only for an entity that sets no restart policy of its
   * own.
   */
  readonly restartPolicy: (type: string) => Schedule.Schedule<unknown, unknown>;
}

export const make = (sql: SqlClient.SqlClient): Retries => {
  /**
   * Requests that failed in this runner: Effect restarts their entity and runs them again from
   * memory, so a storage read must not deliver them too. A new runner starts with none, and its
   * read is what delivers them again.
   */
  const failedHere = new Set<string>();
  /** The retry time of the failure this runner recorded last, by entity address: its next restart's. */
  const lastRetryAt = new Map<string, number>();

  const recordFailure = (type: string, id: string, request: string, now: number) =>
    Effect.gen(function* () {
      failedHere.add(requestKey(type, id, request));
      const [row] = yield* sql<{
        attempts: number;
      }>`INSERT INTO ${sql(TABLE)} (entity_type, entity_id, request_id, attempts, retry_at) VALUES (${type}, ${id}, ${request}, 1, ${now})
        ON CONFLICT (entity_type, entity_id, request_id) DO UPDATE SET attempts = attempts + 1
        RETURNING attempts`;
      const retryAt = now + delayAfter(Number(row?.attempts ?? 1));
      lastRetryAt.set(addressKey(type, id), retryAt);
      yield* sql`UPDATE ${sql(TABLE)} SET retry_at = ${retryAt} WHERE entity_type = ${type} AND entity_id = ${id} AND request_id = ${request}`;
    }).pipe(sql.withTransaction);

  const clear = (type: string, id: string, request: string) =>
    Effect.suspend(() => {
      failedHere.delete(requestKey(type, id, request));
      return sql`DELETE FROM ${sql(TABLE)} WHERE entity_type = ${type} AND entity_id = ${id} AND request_id = ${request}`;
    });

  return {
    ensureTable: Effect.asVoid(sql.unsafe(CREATE_TABLE).raw),
    holds: (requests, now) =>
      Effect.gen(function* () {
        if (requests.length === 0) return [];
        const failed = yield* sql.unsafe<{
          entity_type: string;
          entity_id: string;
          request_id: string;
          retry_at: number;
        }>(
          `SELECT r.entity_type, r.entity_id, r.request_id, r.retry_at FROM ${TABLE} r WHERE ${LIVE}`,
        );
        const byAddress = new Map<string, Array<{ request: string; retryAt: number }>>();
        for (const row of failed) {
          const key = addressKey(row.entity_type, row.entity_id);
          const list = byAddress.get(key) ?? [];
          list.push({ request: row.request_id, retryAt: Number(row.retry_at) });
          byAddress.set(key, list);
        }
        return requests.map(({ type, id, request }) => {
          if (failedHere.has(requestKey(type, id, request))) return "here" as const;
          const records = byAddress.get(addressKey(type, id));
          if (records === undefined) return undefined;
          const own = records.find((record) => record.request === request);
          if (own === undefined) return "later" as const;
          return own.retryAt > now ? ("later" as const) : undefined;
        });
      }),
    observe: (entityType, entityId, handlers) => {
      const wrapped: Record<string, unknown> = {};
      for (const [tag, handler] of Object.entries(handlers)) {
        wrapped[tag] =
          typeof handler !== "function"
            ? handler
            : (
                payload: unknown,
                metadata: { readonly requestId: unknown },
                ...rest: Array<unknown>
              ) => {
                const result: unknown = handler(payload, metadata, ...rest);
                if (!Effect.isEffect(result)) return result;
                const request = String(metadata.requestId);
                return Effect.onExit(result, (exit) =>
                  (Exit.isFailure(exit) && Cause.hasDies(exit.cause)
                    ? recordFailure(entityType, entityId, request, Date.now())
                    : Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)
                      ? clear(entityType, entityId, request)
                      : Effect.void
                  ).pipe(Effect.orDie),
                );
              };
      }
      return wrapped;
    },
    restartPolicy: (type) =>
      Schedule.forever.pipe(
        Schedule.modifyDelay(({ attempt }) =>
          Effect.map(Effect.serviceOption(Entity.CurrentAddress), (address) => {
            const at = Option.isSome(address)
              ? lastRetryAt.get(addressKey(type, address.value.entityId))
              : undefined;
            return Duration.millis(
              at === undefined ? delayAfter(attempt) : Math.max(0, at - Date.now()),
            );
          }),
        ),
      ),
  };
};
