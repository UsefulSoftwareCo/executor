/** Effect-only host lifecycle. These privileged operations are not mounted on the SDK HTTP API. */
import { Context, Effect, Schema } from "effect";
import { ScheduledRunId, ScheduleId, type ScheduledRun } from "./schedules.ts";
import type { AppId, OwnerId, StorageError } from "./shared.ts";

/** Authorize the saved actor against current product membership and app/account access before every dispatch. */
export interface ScheduleAuthority {
  readonly app: AppId;
  readonly owner: OwnerId;
  /** The schedule's actor; null for an app schedule, which an app manager enabled for the app. */
  readonly actor: string | null;
  readonly phase: "start" | "resume";
}
/** Work one tick found: a schedule whose occurrence is due, or a run whose approval was answered or expired. */
export const ScheduledWork = Schema.Union([
  Schema.Struct({ schedule: ScheduleId }),
  Schema.Struct({ run: ScheduledRunId }),
]);
export type ScheduledWork = typeof ScheduledWork.Type;

/** How long a claimed run stays its executor's without a renewal, and how often it is renewed. */
export interface RunLease {
  readonly milliseconds: number;
  readonly renewMilliseconds: number;
}

export interface ScheduledRunOptions {
  readonly runner: string;
  readonly authorize: (target: ScheduleAuthority) => Effect.Effect<void, Error>;
  /**
   * Whether the owner's schedules wait. Asked before anything else and again in the transaction
   * that claims a run. While they wait, a due occurrence moves to the next one without a run, and
   * a run whose approval was just answered is cancelled without calling its tool.
   */
  readonly suspended?: (owner: OwnerId) => Effect.Effect<boolean, StorageError>;
  /**
   * Set by a host whose runs outlive the process that recovers them. The run then holds a lease,
   * renewed while it executes. `recover` with that lease and `endExpired` leave it alone until then.
   */
  readonly lease?: RunLease;
}

/**
 * A host owns the named runner for its whole lifetime. Recovery requires the old runner to have
 * stopped, except for runs under a lease, which recovery can keep.
 */
export interface ScheduleDispatcher {
  readonly tick: (
    options: ScheduledRunOptions & {
      readonly maxCandidates: number;
      /** Start or resume nothing past this many running runs, for a host whose `execute` does not wait for them. */
      readonly maxRunning?: number;
      /**
       * Host-owned admission gate. Skip the effect when full, leaving the occurrence unclaimed for
       * the next wake. A host can also pass `work` to `run` in another process instead: nothing is
       * claimed until one of them executes it, and only one claim succeeds.
       */
      readonly execute: (
        operation: Effect.Effect<void, StorageError>,
        work: ScheduledWork,
      ) => Effect.Effect<void, StorageError>;
    },
  ) => Effect.Effect<void, StorageError>;
  /** Execute work a tick found, if it is still due and unclaimed. */
  readonly run: (
    options: ScheduledRunOptions & {
      readonly work: ScheduledWork;
      readonly maxRunning?: number;
    },
  ) => Effect.Effect<void, StorageError>;
  /** End the runs a stopped runner left running, except, given its `lease`, those still leased. */
  readonly recover: (runner: string, lease?: RunLease) => Effect.Effect<void, StorageError>;
  /** End only the runs whose lease ran out. Safe while other processes execute the runner's runs. */
  readonly endExpired: (runner: string) => Effect.Effect<void, StorageError>;
  readonly nextWake: Effect.Effect<Date | null, StorageError>;
}

/** Optional host observer runs after a terminal transition commits, without payloads or credentials. */
export const ScheduleObservation = Context.Reference<{
  readonly completed: (
    run: Pick<
      ScheduledRun,
      "id" | "scheduleId" | "app" | "owner" | "status" | "startedAt" | "finishedAt"
    >,
  ) => Effect.Effect<void>;
}>("executor/ScheduleObservation", { defaultValue: () => ({ completed: () => Effect.void }) });
