/** Hosts supply durable orchestration independently of app code execution and product authorization. */
import { withLegacyKeys } from "@executor-js/utils/legacy-keys";
import { Schema, type Effect } from "effect";
import {
  WorkflowRunId,
  WorkflowFailure,
  WorkflowValue,
  type WorkflowDriver,
  type HostContext,
  type WorkflowRun,
  type WorkflowRunFailure,
} from "apps/contracts";
import { AppId, BuildId, VersionId } from "./shared.ts";
import { HostApiCheck } from "./host-api.ts";

/** Backend inspection is parsed before it affects a retained run. */
export const WorkflowBackendState = Schema.Union([
  Schema.Struct({
    status: Schema.Literals([
      "queued",
      "running",
      "waiting",
      "paused",
      "waitingForPause",
      "terminated",
      "missing",
    ]),
  }),
  Schema.Struct({ status: Schema.Literal("complete"), output: WorkflowValue }),
  Schema.Struct({ status: Schema.Literal("errored") }),
]);
export type WorkflowBackendState = typeof WorkflowBackendState.Type;
/** All methods are idempotent for a run ID. Backends persist timers and checkpoints. */
export interface WorkflowRuntime {
  readonly start: (run: WorkflowRunId) => Effect.Effect<void, WorkflowFailure>;
  readonly status: (run: WorkflowRunId) => Effect.Effect<WorkflowBackendState, WorkflowFailure>;
  readonly terminate: (run: WorkflowRunId) => Effect.Effect<void, WorkflowFailure>;
}
/** Source metadata is private to the host; no credential values enter engine parameters. */
const WorkflowSeedFields = Schema.Struct({
  runId: WorkflowRunId,
  app: AppId,
  build: BuildId,
  /** The host API revision the app's cache belongs to, for an app that reads it; see `HostApiCheck`. */
  hostApi: Schema.optionalKey(HostApiCheck),
  version: VersionId,
  name: Schema.NonEmptyString,
  input: WorkflowValue,
});
export const WorkflowSeed = WorkflowSeedFields.pipe(withLegacyKeys({ version: "deployment" }));
export type WorkflowSeed = typeof WorkflowSeed.Type;
/** A run's selected accounts and controls. */
export type WorkflowRunContext = HostContext & {
  readonly hostApi: HostApiCheck | undefined;
  readonly database: boolean;
};
/** Background execution uses host-only capabilities, outside the public HTTP/Promise facade. */
export const WorkflowHost = Symbol("executor.WorkflowHost");
/** Execution callbacks acquire fresh account/storage authority on every step. */
export interface WorkflowHost {
  /** Read retained state without reopening accounts or consulting the backend. */
  readonly get: (run: WorkflowRunId) => Effect.Effect<WorkflowRun, WorkflowFailure>;
  /**
   * What a run needs before its code starts. Reading it is tried again for about half a minute
   * unless the answer is certain: a sign-in that has ended, a missing account or a refused use.
   */
  readonly open: (
    run: WorkflowRunId,
  ) => Effect.Effect<
    { readonly seed: WorkflowSeed; readonly context: WorkflowRunContext },
    WorkflowFailure
  >;
  /** A step's fresh accounts, read once: a failure that may pass is the step's retries' to repeat. */
  readonly context: (run: WorkflowRunId) => Effect.Effect<WorkflowRunContext, WorkflowFailure>;
  readonly invoke: (
    run: WorkflowRunId,
    input: {
      readonly kind: "query" | "mutation";
      readonly name: string;
      readonly input: typeof WorkflowValue.Type;
      readonly stepId: string;
      readonly timeout: number;
    },
  ) => Effect.Effect<typeof WorkflowValue.Type, WorkflowFailure>;
  readonly execute: (
    run: WorkflowRunId,
    driver: WorkflowDriver,
  ) => Effect.Effect<typeof WorkflowValue.Type, WorkflowFailure>;
  readonly finish: (
    run: WorkflowRunId,
    result:
      | { readonly ok: true; readonly output: typeof WorkflowValue.Type }
      | {
          readonly ok: false;
          readonly error: WorkflowFailure["reason"];
          /** The failing step and the app's own error, when known. */
          readonly detail?: WorkflowRunFailure;
        },
  ) => Effect.Effect<void, WorkflowFailure>;
  readonly reconcile: Effect.Effect<void, WorkflowFailure>;
}
export type { WorkflowDriver };
