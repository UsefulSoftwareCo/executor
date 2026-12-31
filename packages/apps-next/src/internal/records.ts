import { CRON_PREFIX } from "./job-entities.ts";
import { redact, redactDeep } from "./secrets.ts";
import {
  Cause,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Schema,
  Tracer,
} from "effect";
import {
  ClusterCron,
  ClusterSchema,
  Entity,
  EntityAddress,
  EntityId,
  EntityType,
  MessageStorage,
  Sharding,
  Snowflake,
} from "effect/cluster";
import type { Rpc } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { Workflow, WorkflowEngine } from "effect/workflow";
import { RunsFor } from "../Session.ts";
import { RunMember } from "./member.ts";
import type {
  RecordedError,
  Result,
  RunControlResult,
  RunRef,
  RunUpdate,
  StepAttempt,
} from "../contract.ts";

export const RUNS_TABLE = "apps_runs";
/** Stored for a run whose payload the recorder never saw: it cannot be started over. */
export const UNKNOWN_PAYLOAD = "null";
export const WORKFLOW_PREFIX = "Workflow/";
export const CLOCK_ENTITY = "Workflow/-/DurableClock";
export const REPLAYED_ATTRIBUTE = "workflow.replayed";
export const CRON_EXECUTOR = "executor";
export const MAX_PENDING = 2_000;
const TEXT_CHARS = 1_000;
const PAYLOAD_BYTES = 4_096;

export interface RecordsBatch {
  readonly runs: ReadonlyArray<RunUpdate>;
  readonly steps: ReadonlyArray<StepAttempt>;
  readonly dropped: number;
}

export class EffectShapeChanged extends Error {
  override readonly name = "EffectShapeChanged";
}

type AnyWorkflow = Workflow.Workflow<string, Workflow.AnyStructSchema, Schema.Top, Schema.Top>;
type AnyEntity = Entity.Entity<string, Rpc.Any>;
interface WorkflowLike {
  readonly _tag: string;
  readonly payloadSchema: Schema.Top;
  readonly annotations: Context.Context<never>;
}

const namedMember = (workflow: WorkflowLike, payload: unknown) => {
  const field = Context.get(workflow.annotations, RunsFor);
  if (field === undefined) return undefined;
  const value =
    typeof payload === "object" && payload !== null
      ? (payload as Record<string, unknown>)[field]
      : undefined;
  return { field, member: typeof value === "string" && value.length > 0 ? value : null };
};

interface CronSchedule {
  readonly calculateNextRunFromPrevious: boolean;
  readonly skipIfOlderThan: Duration.Duration;
}

const plain = (value: unknown): unknown => {
  try {
    return JSON.parse(
      JSON.stringify(value, (_key, inner) =>
        typeof inner === "bigint" ? inner.toString() : inner,
      ),
    );
  } catch {
    return String(value);
  }
};

const clip = (text: string) => (text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}…` : text);

export const recordedError = (error: unknown): RecordedError => {
  if (typeof error !== "object" || error === null)
    return { tag: null, message: clip(redact(String(error))), detail: null };
  const record = error as Record<string, unknown>;
  const tag =
    typeof record._tag === "string" ? record._tag : error instanceof Error ? error.name : null;
  const message = typeof record.message === "string" ? record.message : String(error);
  const own: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== "_tag" && key !== "message" && key !== "stack") own[key] = value;
  }
  const text = JSON.stringify(redactDeep(plain(own)));
  return {
    tag: tag === null ? null : redact(tag),
    message: clip(redact(message)),
    detail:
      Object.keys(own).length === 0 || text === undefined || text.length > TEXT_CHARS
        ? null
        : JSON.parse(text),
  };
};

export const causeError = (cause: Cause.Cause<unknown>): RecordedError =>
  recordedError(Cause.squash(cause));

const boundedPayload = (encoded: unknown): unknown => {
  const cleaned = redactDeep(encoded);
  const text = JSON.stringify(cleaned);
  if (text === undefined) return null;
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > PAYLOAD_BYTES ? { truncated: true, bytes } : cleaned;
};

const currentTraceId = Effect.map(Effect.option(Effect.currentParentSpan), (span) =>
  Option.match(span, { onNone: () => null, onSome: (value: Tracer.AnySpan) => value.traceId }),
);

const failure = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

export const cronSchedule = (entity: AnyEntity): CronSchedule | undefined =>
  Option.getOrUndefined(Context.getOption(entity.protocol.annotations, ClusterCron.CronSchedule));

const encodedSlot = (payload: unknown): string | undefined => {
  const dateTime =
    typeof payload === "object" && payload !== null && "dateTime" in payload
      ? payload.dateTime
      : undefined;
  if (typeof dateTime !== "string") return undefined;
  return Option.getOrUndefined(
    Option.map(DateTime.make(dateTime), (parsed) => DateTime.formatIso(DateTime.toUtc(parsed))),
  );
};

export const cronRunPayload = (
  entity: AnyEntity,
  dateTime: DateTime.Utc,
  executor: boolean,
): unknown => {
  const rpc = entity.protocol.requests.get("run") as
    | { readonly payloadSchema?: unknown }
    | undefined;
  const Payload = rpc?.payloadSchema;
  if (typeof Payload !== "function") {
    throw new EffectShapeChanged(
      `${entity.type} has no "run" request with a class payload: Effect's ClusterCron changed`,
    );
  }
  const payload = new (Payload as new (fields: object) => { readonly dateTime?: unknown })(
    executor ? { dateTime, executor: true } : { dateTime },
  );
  if (!DateTime.isDateTime(payload.dateTime) || !DateTime.Equivalence(payload.dateTime, dateTime)) {
    throw new EffectShapeChanged(
      `${entity.type}'s "run" payload no longer carries dateTime: Effect's ClusterCron changed`,
    );
  }
  return payload;
};

export interface Recorder {
  readonly take: () => RecordsBatch | undefined;
  readonly pending: () => number;
  readonly layer: Layer.Layer<
    WorkflowEngine.WorkflowEngine | Sharding.Sharding,
    never,
    | WorkflowEngine.WorkflowEngine
    | Sharding.Sharding
    | SqlClient.SqlClient
    | MessageStorage.MessageStorage
  >;
  readonly cancel: (run: RunRef) => Effect.Effect<Result<RunControlResult>>;
  readonly rerun: (run: RunRef) => Effect.Effect<Result<RunControlResult>>;
  readonly runJob: (name: string) => Effect.Effect<Result<RunControlResult>>;
  readonly reconcile: Effect.Effect<void>;
  readonly stateCleared: (
    removed: ReadonlyArray<{ readonly workflow: string; readonly executionId: string }>,
  ) => void;
  readonly workflows: () => ReadonlyArray<string>;
  readonly jobs: () => ReadonlyArray<string>;
}

export const makeRecorder = (
  options: { readonly now?: () => number; readonly maxPending?: number } = {},
): Recorder => {
  const now = options.now ?? Date.now;
  const maxPending = options.maxPending ?? MAX_PENDING;
  let runs: Array<RunUpdate> = [];
  let steps: Array<StepAttempt> = [];
  let dropped = 0;
  const payloadSent = new Set<string>();
  const sleeping = new Map<string, number>();
  const cancelling = new Set<string>();
  const parkedSeen = new Set<string>();
  let parkedScanned = false;
  const runKey = (ref: RunRef) =>
    ref.kind === "workflow" ? `${ref.workflow}:${ref.executionId}` : `${ref.job}@${ref.slot}`;
  const workflows = new Map<string, AnyWorkflow>();
  const entities = new Map<string, AnyEntity>();
  let engine: WorkflowEngine.WorkflowEngine["Service"] | undefined;
  let sharding: Sharding.Sharding["Service"] | undefined;
  let sql: SqlClient.SqlClient | undefined;
  let storage: MessageStorage.MessageStorage["Service"] | undefined;
  let tableReady = false;

  const room = () => {
    if (runs.length + steps.length < maxPending) return true;
    dropped += 1;
    return false;
  };
  const record = (update: RunUpdate) => {
    if (room()) runs.push(update);
  };
  const run = (update: RunUpdate) => {
    if (cancelling.has(runKey(update.run))) return;
    record(update);
  };
  const step = (attempt: StepAttempt) => {
    if (cancelling.has(`${attempt.run.workflow}:${attempt.run.executionId}`)) return;
    if (room()) steps.push(attempt);
  };

  const ensureTable = Effect.suspend(() => {
    if (tableReady || sql === undefined) return Effect.void;
    const client = sql;
    return Effect.gen(function* () {
      yield* client.unsafe(
        `CREATE TABLE IF NOT EXISTS ${RUNS_TABLE} (workflow TEXT NOT NULL, execution_id TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL, cancel_requested_at INTEGER, ended_at INTEGER, PRIMARY KEY (workflow, execution_id))`,
      ).raw;
      const columns = yield* client.unsafe<{ readonly name: string }>(
        `SELECT name FROM pragma_table_info('${RUNS_TABLE}')`,
      );
      for (const [column, type] of [
        ["cancel_requested_at", "INTEGER"],
        ["ended_at", "INTEGER"],
        ["for_user", "TEXT"],
      ] as const) {
        if (!columns.some((existing) => existing.name === column)) {
          yield* client.unsafe(`ALTER TABLE ${RUNS_TABLE} ADD COLUMN ${column} ${type}`).raw;
        }
      }
      yield* client.unsafe(
        `CREATE INDEX IF NOT EXISTS ${RUNS_TABLE}_cancels ON ${RUNS_TABLE} (cancel_requested_at) WHERE cancel_requested_at IS NOT NULL`,
      ).raw;
      tableReady = true;
    });
  });

  const storePayload = (
    workflow: WorkflowLike,
    executionId: string,
    encoded: unknown,
    forUser: string | null,
  ) =>
    Effect.suspend(() => {
      if (sql === undefined) return Effect.void;
      const client = sql;
      return ensureTable.pipe(
        Effect.andThen(
          client.unsafe(
            `INSERT OR IGNORE INTO ${RUNS_TABLE} (workflow, execution_id, payload, created_at, for_user) VALUES (?, ?, ?, ?, ?)`,
            [workflow._tag, executionId, JSON.stringify(encoded), now(), forUser],
          ).raw,
        ),
      );
    }).pipe(
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    );

  const readPayload = (workflow: WorkflowLike, executionId: string) =>
    Effect.suspend(() => {
      if (sql === undefined) return Effect.succeed(undefined);
      const client = sql;
      return ensureTable.pipe(
        Effect.andThen(
          client.unsafe<{ readonly payload: string }>(
            `SELECT payload FROM ${RUNS_TABLE} WHERE workflow = ? AND execution_id = ?`,
            [workflow._tag, executionId],
          ),
        ),
        Effect.map((rows) =>
          rows[0] === undefined || rows[0].payload === UNKNOWN_PAYLOAD
            ? undefined
            : (JSON.parse(rows[0].payload) as unknown),
        ),
      );
    }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

  const readForUser = (workflow: WorkflowLike, executionId: string) =>
    Effect.suspend(() => {
      if (sql === undefined) return Effect.succeed(null);
      const client = sql;
      return ensureTable.pipe(
        Effect.andThen(
          client.unsafe<{ readonly for_user: string | null }>(
            `SELECT for_user FROM ${RUNS_TABLE} WHERE workflow = ? AND execution_id = ?`,
            [workflow._tag, executionId],
          ),
        ),
        Effect.map((rows) => rows[0]?.for_user ?? null),
      );
    }).pipe(Effect.catchCause(() => Effect.succeed(null)));

  const markEnded = (workflow: string, executionId: string, at: number | null) =>
    Effect.suspend(() => {
      if (sql === undefined) return Effect.void;
      const client = sql;
      return ensureTable.pipe(
        Effect.andThen(
          client.unsafe(
            `INSERT INTO ${RUNS_TABLE} (workflow, execution_id, payload, created_at, ended_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (workflow, execution_id) DO UPDATE SET ended_at = excluded.ended_at`,
            [workflow, executionId, UNKNOWN_PAYLOAD, now(), at],
          ).raw,
        ),
      );
    }).pipe(
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    );

  const markCancel = (workflow: string, executionId: string, at: number | null) =>
    Effect.suspend(() => {
      if (sql === undefined) return Effect.void;
      const client = sql;
      return ensureTable.pipe(
        Effect.andThen(
          client.unsafe(
            `UPDATE ${RUNS_TABLE} SET cancel_requested_at = ? WHERE workflow = ? AND execution_id = ?`,
            [at, workflow, executionId],
          ).raw,
        ),
      );
    }).pipe(
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    );

  const markedCancels = Effect.suspend(() => {
    if (sql === undefined)
      return Effect.succeed(
        [] as ReadonlyArray<{ readonly workflow: string; readonly execution_id: string }>,
      );
    const client = sql;
    return ensureTable.pipe(
      Effect.andThen(
        client.unsafe<{ readonly workflow: string; readonly execution_id: string }>(
          `SELECT workflow, execution_id FROM ${RUNS_TABLE} WHERE cancel_requested_at IS NOT NULL`,
        ),
      ),
    );
  }).pipe(
    Effect.catchCause(() =>
      Effect.succeed(
        [] as ReadonlyArray<{ readonly workflow: string; readonly execution_id: string }>,
      ),
    ),
  );

  const isInterruption = (cause: Cause.Cause<unknown>) => {
    if (Cause.hasInterruptsOnly(cause)) return true;
    const error = Cause.squash(cause);
    return (
      typeof error === "object" &&
      error !== null &&
      /Interrupt/u.test(
        String((error as { readonly _tag?: unknown })._tag ?? (error as Error).name),
      )
    );
  };

  const reportParked = Effect.suspend(() => {
    if (sql === undefined || parkedScanned) return Effect.void;
    parkedScanned = true;
    const client = sql;
    return Effect.gen(function* () {
      const stored = yield* client.unsafe<{
        readonly entity_type: string;
        readonly entity_id: string;
      }>(
        `SELECT DISTINCT
           CASE WHEN m.entity_type = ? THEN coalesce(
             (SELECT w.entity_type FROM cluster_messages w
               WHERE w.entity_id = m.entity_id AND w.entity_type LIKE '${WORKFLOW_PREFIX}%' AND w.entity_type != ? LIMIT 1),
             m.entity_type) ELSE m.entity_type END AS entity_type,
           m.entity_id AS entity_id
         FROM cluster_messages m
         WHERE m.processed = 0 AND (m.entity_type LIKE '${WORKFLOW_PREFIX}%' OR m.entity_type LIKE '${CRON_PREFIX}%')`,
        [CLOCK_ENTITY, CLOCK_ENTITY],
      );
      for (const { entity_type, entity_id } of stored) {
        if (entity_type === CLOCK_ENTITY) continue;
        const key = `${entity_type}|${entity_id}`;
        if (parkedSeen.has(key)) continue;
        const workflow = entity_type.startsWith(WORKFLOW_PREFIX)
          ? entity_type.slice(WORKFLOW_PREFIX.length)
          : undefined;
        const job = workflow === undefined ? entity_type.slice(CRON_PREFIX.length) : undefined;
        if (workflow !== undefined && workflows.has(workflow)) continue;
        if (job !== undefined && entities.has(entity_type)) continue;
        parkedSeen.add(key);
        record({
          run:
            workflow !== undefined
              ? { kind: "workflow", workflow, executionId: entity_id }
              : { kind: "scheduled", job: job ?? entity_type, slot: entity_id },
          status: "parked",
          time: now(),
          error: {
            tag: "Parked",
            message: `Waits for the ${workflow !== undefined ? `workflow ${workflow}` : `scheduled job ${job}`}, which this version does not register. It resumes when a version registers it again.`,
            detail: { waitingFor: workflow !== undefined ? { workflow } : { job } },
          },
        });
      }
    });
  }).pipe(Effect.catchCause(() => Effect.void));

  const reconcile: Recorder["reconcile"] = Effect.gen(function* () {
    yield* reportParked;
    if (engine === undefined) return;
    const marked = yield* markedCancels;
    const keys = new Set([
      ...cancelling,
      ...marked.map((row) => `${row.workflow}:${row.execution_id}`),
    ]);
    for (const key of keys) {
      const split = key.indexOf(":");
      const name = key.slice(0, split);
      const executionId = key.slice(split + 1);
      const workflow = workflows.get(name);
      if (workflow === undefined) continue;
      cancelling.add(key);
      const result = yield* engine.poll(workflow, executionId);
      if (Option.isNone(result) || result.value._tag !== "Complete") continue;
      const exit = (result.value as { readonly exit: Exit.Exit<unknown, unknown> }).exit;
      const ref = workflowRef(workflow, executionId);
      const time = now();
      cancelling.delete(key);
      yield* markCancel(name, executionId, null);
      yield* markEnded(name, executionId, time);
      if (Exit.isSuccess(exit))
        record({ run: ref, status: "completed", time, error: null, wakeAt: null });
      else if (isInterruption(exit.cause))
        record({ run: ref, status: "cancelled", time, wakeAt: null });
      else
        record({ run: ref, status: "failed", time, error: causeError(exit.cause), wakeAt: null });
    }
  }).pipe(Effect.catchCause(() => Effect.void)) as Effect.Effect<void>;

  const encodePayload = (workflow: WorkflowLike, payload: unknown) =>
    Schema.encodeUnknownEffect(Schema.toCodecJson(workflow.payloadSchema))(payload).pipe(
      Effect.catchCause(() => Effect.succeed(plain(payload))),
    ) as Effect.Effect<unknown>;

  const workflowRef = (workflow: WorkflowLike, executionId: string): RunRef => ({
    kind: "workflow",
    workflow: workflow._tag,
    executionId,
  });

  const wrapEngine = (
    upstream: WorkflowEngine.WorkflowEngine["Service"],
  ): WorkflowEngine.WorkflowEngine["Service"] => {
    const wrapped: WorkflowEngine.WorkflowEngine["Service"] = {
      ...upstream,
      register: (workflow, execute) => {
        workflows.set(workflow._tag, workflow as unknown as AnyWorkflow);
        return upstream.register(workflow, (payload, executionId) =>
          Effect.gen(function* () {
            const ref = workflowRef(workflow, executionId);
            const key = `${workflow._tag}:${executionId}`;
            const traceId = yield* currentTraceId;
            const first = !payloadSent.has(key);
            const encoded = first ? yield* encodePayload(workflow, payload) : undefined;
            if (first) payloadSent.add(key);
            const named = namedMember(workflow, payload);
            const forUser =
              named === undefined ? yield* readForUser(workflow, executionId) : named.member;
            if (first && named !== undefined && named.member === null)
              yield* Effect.logWarning(
                `${workflow._tag}'s Session.RunsFor names the payload field "${named.field}", which is not a non-empty string in this run's payload, so the run is recorded for no member`,
              );
            run({
              run: ref,
              status: "running",
              time: now(),
              traceId,
              ...(first ? { payload: boundedPayload(encoded), forUser } : {}),
            });
            const instance = yield* WorkflowEngine.WorkflowInstance;
            sleeping.delete(key);
            return yield* execute(payload, executionId).pipe(
              Effect.provideService(RunMember, forUser),
              Effect.onExit((exit) =>
                Effect.andThen(
                  Exit.isSuccess(exit) ||
                    (!Cause.hasInterruptsOnly(exit.cause) &&
                      !Context.get(workflow.annotations, Workflow.SuspendOnFailure))
                    ? markEnded(workflow._tag, executionId, now())
                    : Effect.void,
                  Effect.sync(() => {
                    const wakeAt = sleeping.get(key);
                    sleeping.delete(key);
                    const time = now();
                    if (Exit.isSuccess(exit))
                      return run({
                        run: ref,
                        status: "completed",
                        time,
                        error: null,
                        wakeAt: null,
                      });
                    if (!Cause.hasInterruptsOnly(exit.cause)) {
                      const suspends = Context.get(workflow.annotations, Workflow.SuspendOnFailure);
                      return run({
                        run: ref,
                        status: suspends ? "suspended" : "failed",
                        time,
                        error: causeError(exit.cause),
                        wakeAt: null,
                      });
                    }
                    if (instance.failed && instance.cause !== undefined) {
                      return run({
                        run: ref,
                        status: "suspended",
                        time,
                        error: causeError(instance.cause),
                        wakeAt: null,
                      });
                    }
                    run(
                      wakeAt === undefined
                        ? { run: ref, status: "waiting", time }
                        : { run: ref, status: "sleeping", time, wakeAt },
                    );
                  }),
                ),
              ),
            );
          }),
        );
      },
      execute: (workflow, executeOptions) =>
        Effect.gen(function* () {
          workflows.set(workflow._tag, workflow as unknown as AnyWorkflow);
          const encoded = yield* encodePayload(workflow, executeOptions.payload);
          const named = namedMember(workflow, executeOptions.payload);
          const forUser = named === undefined ? yield* RunMember : named.member;
          yield* storePayload(workflow, executeOptions.executionId, encoded, forUser);
          return yield* upstream.execute(workflow, executeOptions);
        }) as never,
      activityExecute: (activity, attempt) =>
        Effect.gen(function* () {
          const instance = yield* WorkflowEngine.WorkflowInstance;
          const traceId = yield* currentTraceId;
          let ranAt: number | undefined;
          let ranFor = 0;
          const observed = Object.create(activity, {
            executeEncoded: {
              value: Effect.suspend(() => {
                ranAt = now();
                return activity.executeEncoded;
              }).pipe(
                Effect.onExit(() =>
                  Effect.sync(() => {
                    ranFor = now() - (ranAt ?? now());
                  }),
                ),
              ),
            },
          }) as typeof activity;
          const calledAt = now();
          const result = yield* upstream.activityExecute(observed, attempt);
          const ran = ranAt !== undefined;
          yield* Effect.annotateCurrentSpan(REPLAYED_ATTRIBUTE, !ran);
          const base = {
            run: { workflow: instance.workflow._tag, executionId: instance.executionId },
            step: activity.name,
            attempt,
            replayed: !ran,
            startTime: ranAt ?? calledAt,
            durationMs: ran ? ranFor : 0,
            traceId,
          };
          if (result._tag === "Complete") {
            const failed = Exit.isFailure(result.exit);
            step({
              ...base,
              status: failed ? "error" : "ok",
              error: failed ? causeError(result.exit.cause) : null,
            });
          } else if (ran) {
            const cause = result.cause;
            step({
              ...base,
              status: "error",
              error: cause === undefined ? null : causeError(cause),
            });
          } else {
            step({ ...base, status: "suspended", error: null });
          }
          return result;
        }) as never,
      interrupt: (workflow, executionId) =>
        Effect.andThen(
          upstream.interrupt(workflow, executionId),
          Effect.suspend(() => {
            const ref = workflowRef(workflow, executionId);
            record({ run: ref, status: "cancelling", time: now(), wakeAt: null });
            cancelling.add(runKey(ref));
            return markCancel(workflow._tag, executionId, now());
          }),
        ),
      scheduleClock: (workflow, clockOptions) =>
        Effect.gen(function* () {
          const key = `${workflow._tag}:${clockOptions.executionId}`;
          const wakeAt = now() + Duration.toMillis(clockOptions.clock.duration);
          // external: a replay schedules every sleep the body reaches again, those already over included, so only a sleep whose clock has not fired yet says when the run wakes.
          const instance = yield* Effect.serviceOption(WorkflowEngine.WorkflowInstance);
          const over =
            Option.isSome(instance) &&
            Option.isSome(
              yield* upstream
                .deferredResult(clockOptions.clock.deferred)
                .pipe(Effect.provideService(WorkflowEngine.WorkflowInstance, instance.value)),
            );
          if (!over) sleeping.set(key, Math.min(sleeping.get(key) ?? wakeAt, wakeAt));
          return yield* upstream.scheduleClock(workflow, clockOptions);
        }),
    };
    return wrapped;
  };

  const runningSlots = new Set<string>();
  const cancellingSlots = new Set<string>();
  const slotKey = (job: string, slot: string) => `${job}\u0000${slot}`;

  const wrapRunHandler =
    (
      entity: AnyEntity,
      schedule: CronSchedule,
      address: EntityAddress.EntityAddress | undefined,
      handler: (request: {
        readonly payload: { readonly dateTime: DateTime.Utc };
      }) => Effect.Effect<unknown, unknown, unknown>,
    ) =>
    (request: { readonly payload: { readonly dateTime: DateTime.Utc } }) => {
      const joinsChain =
        schedule.calculateNextRunFromPrevious &&
        address !== undefined &&
        address.entityId !== CRON_EXECUTOR;
      if (joinsChain) return handler(request);
      const dateTime = request.payload.dateTime;
      const ref: RunRef = {
        kind: "scheduled",
        job: entity.type.slice(CRON_PREFIX.length),
        slot: DateTime.formatIso(dateTime),
      };
      const tooOld =
        DateTime.toEpochMillis(dateTime) < now() - Duration.toMillis(schedule.skipIfOlderThan);
      if (tooOld) {
        return handler(request).pipe(
          Effect.ensuring(Effect.sync(() => run({ run: ref, status: "skipped", time: now() }))),
        );
      }
      const key = slotKey(ref.job, ref.slot);
      return Effect.gen(function* () {
        const traceId = yield* currentTraceId;
        runningSlots.add(key);
        run({ run: ref, status: "running", time: now(), traceId });
        return yield* handler(request).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              runningSlots.delete(key);
              const cancelling = cancellingSlots.delete(key);
              if (Exit.isSuccess(exit))
                return run({ run: ref, status: "completed", time: now(), error: null });
              if (cancelling)
                return run({
                  run: ref,
                  status: "cancelled",
                  time: now(),
                  error: Cause.hasInterruptsOnly(exit.cause) ? null : causeError(exit.cause),
                });
              if (Cause.hasInterruptsOnly(exit.cause)) return;
              run({ run: ref, status: "retrying", time: now(), error: causeError(exit.cause) });
            }),
          ),
        );
      });
    };

  const wrapSharding = (upstream: Sharding.Sharding["Service"]): Sharding.Sharding["Service"] => ({
    ...upstream,
    registerEntity: (entity, handlers, registerOptions) => {
      const schedule = entity.type.startsWith(CRON_PREFIX)
        ? cronSchedule(entity as unknown as AnyEntity)
        : undefined;
      if (schedule === undefined) return upstream.registerEntity(entity, handlers, registerOptions);
      entities.set(entity.type, entity as unknown as AnyEntity);
      const observed = Effect.flatMap(Effect.serviceOption(Entity.CurrentAddress), (address) =>
        Effect.map(handlers, (built) => {
          const original = (built as Record<string, unknown>).run;
          if (typeof original !== "function") return built;
          return {
            ...built,
            run: wrapRunHandler(
              entity as unknown as AnyEntity,
              schedule,
              Option.getOrUndefined(address),
              original as never,
            ),
          };
        }),
      );
      return upstream.registerEntity(entity, observed as typeof handlers, registerOptions);
    },
  });

  const workflowAddresses = (
    workflow: AnyWorkflow,
    executionId: string,
    shards: Sharding.Sharding["Service"],
  ) => {
    const id = EntityId.make(executionId);
    const group = Context.get(workflow.annotations, ClusterSchema.ShardGroup)(id);
    return [`${WORKFLOW_PREFIX}${workflow._tag}`, CLOCK_ENTITY].map((type) =>
      EntityAddress.make({
        entityType: EntityType.make(type),
        entityId: id,
        shardId: shards.getShardId(id, group),
      }),
    );
  };

  const notRunning = (what: string) =>
    failure("NotRunning", `${what} is not running yet: the app has not started its runner.`);

  const slotWaiting = (
    messages: MessageStorage.MessageStorage["Service"],
    address: EntityAddress.EntityAddress,
    slot: string,
  ) =>
    Effect.gen(function* () {
      const forSlot = (yield* messages.requestsForAddress({ address, tag: "run" })).filter(
        (request) => encodedSlot(request.payload) === slot,
      );
      if (forSlot.length === 0) return [];
      const ended = new Set(
        (yield* messages.repliesForUnfiltered(
          forSlot.map((request) => Snowflake.Snowflake(request.requestId)),
        ))
          .filter((reply) => reply._tag === "WithExit")
          .map((reply) => reply.requestId),
      );
      return forSlot
        .filter((request) => !ended.has(request.requestId))
        .map((request) => Snowflake.Snowflake(request.requestId));
    });

  const cancel: Recorder["cancel"] = (ref) =>
    Effect.gen(function* () {
      if (engine === undefined || sharding === undefined) return notRunning("The engine");
      if (ref.kind === "workflow") {
        const workflow = workflows.get(ref.workflow);
        if (workflow === undefined)
          return failure("UnknownWorkflow", `The app registers no workflow named ${ref.workflow}.`);
        const result = yield* engine.poll(workflow, ref.executionId);
        if (Option.isNone(result)) return failure("RunNotFound", "The app has no such run.");
        if (result.value._tag === "Complete") {
          return failure("RunEnded", "The run has already ended. Run it again with rerun instead.");
        }
        yield* engine.interrupt(workflow, ref.executionId);
        return { ok: true, value: { run: ref, action: "cancelled" } } as const;
      }
      const entity = entities.get(`${CRON_PREFIX}${ref.job}`);
      const schedule = entity === undefined ? undefined : cronSchedule(entity);
      if (entity === undefined || schedule === undefined)
        return failure("UnknownJob", `The app registers no scheduled job named ${ref.job}.`);
      if (storage === undefined) return notRunning("The message storage");
      const entityId = EntityId.make(
        schedule.calculateNextRunFromPrevious ? CRON_EXECUTOR : ref.slot,
      );
      const group = Context.get(entity.protocol.annotations, ClusterSchema.ShardGroup)(entityId);
      const address = EntityAddress.make({
        entityType: EntityType.make(entity.type),
        entityId,
        shardId: sharding.getShardId(entityId, group),
      });
      const waiting = yield* slotWaiting(storage, address, ref.slot);
      if (waiting.length === 0)
        return failure(
          "RunEnded",
          "The slot has already ended, so there is nothing to cancel. Run the job now with runJob instead.",
        );
      const key = slotKey(ref.job, ref.slot);
      const running = runningSlots.has(key);
      if (running) cancellingSlots.add(key);
      run({ run: ref, status: running ? "cancelling" : "cancelled", time: now() });
      yield* storage.clearAddress(address);
      return {
        ok: true,
        value: { run: ref, action: running ? "cancelling" : "cancelled" },
      } as const;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failure("CancelFailed", causeError(cause).message)),
      ),
    ) as Effect.Effect<Result<RunControlResult>>;

  const runJob: Recorder["runJob"] = (name) =>
    Effect.gen(function* () {
      if (sharding === undefined) return notRunning("The scheduler");
      const entity = entities.get(`${CRON_PREFIX}${name}`);
      const schedule = entity === undefined ? undefined : cronSchedule(entity);
      if (entity === undefined || schedule === undefined)
        return failure("UnknownJob", `The app registers no scheduled job named ${name}.`);
      const at = yield* DateTime.now;
      const payload = cronRunPayload(entity, at, schedule.calculateNextRunFromPrevious);
      const client = (yield* sharding.makeClient(entity)) as unknown as (id: string) => {
        readonly run: (
          payload: unknown,
          options: { readonly discard: true },
        ) => Effect.Effect<void, unknown>;
      };
      const address = schedule.calculateNextRunFromPrevious
        ? CRON_EXECUTOR
        : DateTime.formatIso(at);
      yield* client(address).run(payload, { discard: true });
      return {
        ok: true,
        value: {
          run: { kind: "scheduled", job: name, slot: DateTime.formatIso(at) },
          action: "started",
        },
      } as const;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failure("RunJobFailed", causeError(cause).message)),
      ),
    ) as Effect.Effect<Result<RunControlResult>>;

  const rerun: Recorder["rerun"] = (ref) =>
    Effect.gen(function* () {
      if (ref.kind === "scheduled") return yield* runJob(ref.job);
      if (engine === undefined || sharding === undefined) return notRunning("The engine");
      const workflow = workflows.get(ref.workflow);
      if (workflow === undefined)
        return failure("UnknownWorkflow", `The app registers no workflow named ${ref.workflow}.`);
      const result = yield* engine.poll(workflow, ref.executionId);
      if (Option.isNone(result)) return failure("RunNotFound", "The app has no such run.");
      const ended =
        result.value._tag === "Complete" ||
        (result.value as { readonly failed?: boolean }).failed === true;
      if (!ended)
        return failure("RunNotEnded", "The run has not ended. Cancel it first, then run it again.");
      const encoded = yield* readPayload(workflow, ref.executionId);
      if (encoded === undefined)
        return failure(
          "PayloadUnknown",
          "The app has no stored payload for this run, so it cannot be started over.",
        );
      const payload = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(workflow.payloadSchema))(
        encoded,
      );
      if (storage === undefined) return notRunning("The message storage");
      for (const address of workflowAddresses(workflow, ref.executionId, sharding))
        yield* storage.clearAddress(address);
      payloadSent.delete(`${workflow._tag}:${ref.executionId}`);
      cancelling.delete(runKey(ref));
      yield* markCancel(workflow._tag, ref.executionId, null);
      yield* markEnded(workflow._tag, ref.executionId, null);
      yield* engine.execute(workflow, {
        executionId: ref.executionId,
        payload: payload as object,
        discard: true,
      });
      return { ok: true, value: { run: ref, action: "restarted" } } as const;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed(failure("RerunFailed", causeError(cause).message)),
      ),
    ) as Effect.Effect<Result<RunControlResult>>;

  const layer: Recorder["layer"] = Layer.effectContext(
    Effect.gen(function* () {
      sql = yield* SqlClient.SqlClient;
      storage = yield* MessageStorage.MessageStorage;
      tableReady = false;
      parkedScanned = false;
      sharding = wrapSharding(yield* Sharding.Sharding);
      engine = wrapEngine(yield* WorkflowEngine.WorkflowEngine);
      return Context.make(WorkflowEngine.WorkflowEngine, engine).pipe(
        Context.add(Sharding.Sharding, sharding),
      );
    }),
  );

  return {
    take: () => {
      if (runs.length === 0 && steps.length === 0 && dropped === 0) return undefined;
      const batch = { runs, steps, dropped };
      runs = [];
      steps = [];
      dropped = 0;
      return batch;
    },
    pending: () => runs.length + steps.length,
    layer,
    cancel,
    rerun,
    runJob,
    reconcile,
    stateCleared: (removed) => {
      for (const { workflow, executionId } of removed)
        record({
          run: { kind: "workflow", workflow, executionId },
          status: "completed",
          time: now(),
          stateCleared: true,
        });
    },
    workflows: () => [...workflows.keys()],
    jobs: () => [...entities.keys()].map((type) => type.slice(CRON_PREFIX.length)),
  };
};
