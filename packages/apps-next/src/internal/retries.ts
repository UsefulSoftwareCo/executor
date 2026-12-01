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

const TABLE = "apps_retry_delays";

/**
 * The SQL condition, on a record `r`, that its request is still waiting: a request that was
 * cancelled, or ended some other way, leaves its record behind and must not hold anything.
 */
const LIVE = `EXISTS (SELECT 1 FROM cluster_messages m WHERE m.request_id = CAST(r.request_id AS INTEGER) AND m.processed = 0)`;

/** Effect's default entity restart delay after `attempts` failures in a row. */
export const delayAfter = (attempts: number): number =>
  Math.min(500 * 1.5 ** Math.max(0, attempts - 1), 10_000);

export const ensureTable = (sql: SqlStorage) =>
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${TABLE} (entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, request_id TEXT NOT NULL, attempts INTEGER NOT NULL, retry_at INTEGER NOT NULL, PRIMARY KEY (entity_type, entity_id, request_id))`,
  );

/**
 * Requests that failed in this copy: Effect restarts their entity and runs them again from
 * memory, so a storage read must not deliver them too. A new copy starts with none, and its read
 * is what delivers them again.
 */
const failedHere = new WeakMap<SqlStorage, Set<string>>();
/** The retry time of the failure this copy recorded last, by entity address: its next restart's. */
const lastRetryAt = new WeakMap<SqlStorage, Map<string, number>>();
const addressKey = (type: string, id: string) => `${type}\u0000${id}`;
const requestKey = (type: string, id: string, request: string) =>
  `${type}\u0000${id}\u0000${request}`;

const recordFailure = (sql: SqlStorage, type: string, id: string, request: string, now: number) => {
  const here = failedHere.get(sql) ?? new Set<string>();
  here.add(requestKey(type, id, request));
  failedHere.set(sql, here);
  const previous = sql
    .exec<{ attempts: number }>(
      `SELECT attempts FROM ${TABLE} WHERE entity_type = ? AND entity_id = ? AND request_id = ?`,
      type,
      id,
      request,
    )
    .toArray()[0]?.attempts;
  const attempts = (previous ?? 0) + 1;
  const retryAt = now + delayAfter(attempts);
  const last = lastRetryAt.get(sql) ?? new Map<string, number>();
  last.set(addressKey(type, id), retryAt);
  lastRetryAt.set(sql, last);
  sql.exec(
    `INSERT OR REPLACE INTO ${TABLE} (entity_type, entity_id, request_id, attempts, retry_at) VALUES (?, ?, ?, ?, ?)`,
    type,
    id,
    request,
    attempts,
    retryAt,
  );
};

const clear = (sql: SqlStorage, type: string, id: string, request: string) => {
  failedHere.get(sql)?.delete(requestKey(type, id, request));
  sql.exec(
    `DELETE FROM ${TABLE} WHERE entity_type = ? AND entity_id = ? AND request_id = ?`,
    type,
    id,
    request,
  );
};

/**
 * Why a stored request must not be delivered now, if it must not:
 * - `here`: it failed in this copy, which runs it again itself;
 * - `later`: it failed and its delay has not run out, or it waits behind its entity's failed
 *   request. A later read must see it again, so its claim is released.
 */
export const hold = (
  sql: SqlStorage,
  type: string,
  id: string,
  request: string,
  now: number,
): "here" | "later" | undefined => {
  if (failedHere.get(sql)?.has(requestKey(type, id, request)) === true) return "here";
  const failed = sql
    .exec<{ request_id: string; retry_at: number }>(
      `SELECT r.request_id, r.retry_at FROM ${TABLE} r WHERE r.entity_type = ? AND r.entity_id = ? AND ${LIVE}`,
      type,
      id,
    )
    .toArray();
  if (failed.length === 0) return undefined;
  const own = failed.find((row) => row.request_id === request);
  if (own === undefined) return "later";
  return Number(own.retry_at) > now ? "later" : undefined;
};

/**
 * The SQL condition, on `cluster_messages`, for a message that is not due because of a failure:
 * its own delay has not run out (`?`, now), or it waits behind its entity's failed request.
 */
export const retryingWhere = `EXISTS (SELECT 1 FROM ${TABLE} r WHERE r.entity_type = cluster_messages.entity_type AND r.entity_id = cluster_messages.entity_id AND ${LIVE} AND (r.retry_at > ? OR r.request_id <> CAST(cluster_messages.request_id AS TEXT)))`;

/** The earliest pending retry, in epoch milliseconds. */
export const nextRetry = (sql: SqlStorage, now: number): number | null => {
  const at = sql
    .exec<{ at: number | null }>(
      `SELECT min(r.retry_at) AS at FROM ${TABLE} r WHERE r.retry_at > ? AND ${LIVE}`,
      now,
    )
    .one().at;
  return at === null ? null : Number(at);
};

/**
 * Wrap an entity's handlers so each request's outcome is recorded: a defect counts an attempt,
 * anything but an interruption clears the record.
 */
export const observe = (
  sql: SqlStorage,
  entityType: string,
  entityId: string,
  handlers: Record<string, unknown>,
): Record<string, unknown> => {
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
              Effect.sync(() => {
                if (Exit.isFailure(exit) && Cause.hasDies(exit.cause)) {
                  recordFailure(sql, entityType, entityId, request, Date.now());
                } else if (Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause)) {
                  clear(sql, entityType, entityId, request);
                }
              }),
            );
          };
  }
  return wrapped;
};

/**
 * Effect's entity restart policy, continued from the record instead of from the start: the delay
 * before restarting an entity after a defect is what is left of the delay this copy just recorded
 * for that entity's address (whose attempt count carries over from earlier copies), so a new copy
 * does not retry sooner than one left running would, and two addresses of one type keep their own
 * backoff. With none (a handler that failed to build), it is Effect's own delay for that attempt.
 * Only for an entity that sets no restart policy of its own.
 */
export const restartPolicy = (sql: SqlStorage, type: string) =>
  Schedule.forever.pipe(
    Schedule.modifyDelay(({ attempt }) =>
      Effect.map(Effect.serviceOption(Entity.CurrentAddress), (address) => {
        const at = Option.isSome(address)
          ? lastRetryAt.get(sql)?.get(addressKey(type, address.value.entityId))
          : undefined;
        return Duration.millis(
          at === undefined ? delayAfter(attempt) : Math.max(0, at - Date.now()),
        );
      }),
    ),
  );
