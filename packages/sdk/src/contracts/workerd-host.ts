/** Private host capabilities and parsed app requests for the embedded workerd runtime. */
import { Schema } from "effect";
import {
  CallerSession,
  HostRequest,
  InvocationDeadline,
  HostAccount,
  TrustedToolApproval,
  WorkflowReplay,
  WorkflowRunId,
  WorkflowRunFailure,
  WorkflowValue,
} from "apps/contracts";
import { WorkflowSeed } from "./workflow-runtime.ts";
import { HostApiCheck } from "./host-api.ts";
import { RetainedWorkerBuild, WorkerBundle, WorkerFramework } from "./worker-build.ts";
import { CodeFiles } from "./source.ts";
import {
  RuntimeAppsDependencyMissing,
  RuntimeBuildFailed,
  RuntimeProtocolUnsupported,
} from "./runtime.ts";
import type { RpcTarget } from "capnweb";

/**
 * An account as the product sends it to the runner. `owner` comes with one signed in through the
 * instance operator's own OAuth client, whose limits all owners share. The runner removes it.
 */
export const RunnerAccount = Schema.Struct({
  ...HostAccount.fields,
  owner: Schema.optionalKey(Schema.NonEmptyString),
});
export type RunnerAccount = typeof RunnerAccount.Type;
const RunnerAccountSlots = Schema.Record(
  Schema.NonEmptyString,
  Schema.Union([RunnerAccount, Schema.Array(RunnerAccount)]),
);
/** An invocation's accounts by scope; see `HostAccounts`. */
export const RunnerAccounts = Schema.Struct({
  app: RunnerAccountSlots,
  user: Schema.optionalKey(RunnerAccountSlots),
});
export type RunnerAccounts = typeof RunnerAccounts.Type;

/**
 * The serving product authorizes and binds these values before invoking app code. Code is not
 * part of an invocation: the runner asks the invocation's callbacks for it on a cold start.
 */
export const WorkerInvocation = Schema.Struct({
  app: Schema.NonEmptyString,
  build: Schema.NonEmptyString,
  /** The host API revision the app's cache belongs to, for an app that reads it; see `HostApiCheck`. */
  hostApi: Schema.optionalKey(HostApiCheck),
  database: Schema.Boolean,
  command: HostRequest,
  accounts: RunnerAccounts,
  approval: Schema.optionalKey(TrustedToolApproval),
  replay: Schema.optionalKey(WorkflowReplay),
  deadline: Schema.optionalKey(InvocationDeadline),
  /** The client session the call comes from; see `CallerSession`. */
  callerSession: Schema.optionalKey(CallerSession),
  /** The scheduled run the invocation serves, for telemetry; see `InvocationRun`. */
  run: Schema.optionalKey(Schema.String),
  headers: Schema.Record(Schema.String, Schema.String),
  /** The incoming request the call's outgoing requests count against; see `AppInvocation.outboundGroup`. */
  outboundGroup: Schema.optionalKey(Schema.NonEmptyString),
  /** Whether the invocation may ask for input or manage workflows through its callbacks. */
  elicitation: Schema.Boolean,
  workflowControls: Schema.Boolean,
});
export type WorkerInvocation = typeof WorkerInvocation.Type;
/** Bound each RPC string and the UTF-8 file contents held by one invocation. */
export const skillReplyLimits = { chunkChars: 1_000_000, totalBytes: 32 * 1024 * 1024 } as const;

/** Only these capabilities cross from a live app invocation back to the product. */
export interface AppHostCallbacks extends RpcTarget {
  skillChunk(text: string): Promise<void>;
  elicit(input: string): Promise<string>;
  control(input: string): Promise<string>;
  /** The invocation's encoded build, read only when the runner cold-starts its Worker. */
  load(): Promise<string>;
}
/** Sources declare the `apps` release they use in `dependencies.apps`; the host has none. */
export const CompileWorkerApp = Schema.Struct({
  files: CodeFiles,
  /** Public file paths relative to `ui/public/`, served beside the build and never compiled. */
  public: Schema.optional(Schema.Array(Schema.String)),
  /** Paths of files the app must not find among its packaged files. Code can still import them. */
  unpacked: Schema.optional(Schema.Array(Schema.String)),
});
/** Compiler output is validated before it is retained by the host, which stores the framework once. */
export const CompiledWorkerApp = Schema.Struct({
  bundle: WorkerBundle,
  framework: WorkerFramework,
  protocol: RetainedWorkerBuild.fields.protocol,
  requirements: Schema.Json,
  ui: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        contentType: Schema.String,
        body: Schema.Uint8ArrayFromBase64,
      }),
    ),
  ),
});
export type CompiledWorkerApp = typeof CompiledWorkerApp.Type;
/** Expected build failures cross the RPC boundary typed, so the deploy can explain them. */
export const CompileWorkerResult = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), value: CompiledWorkerApp }),
  Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Union([
      RuntimeBuildFailed,
      RuntimeProtocolUnsupported,
      RuntimeAppsDependencyMissing,
    ]),
  }),
]);
/** RPC surface hosted by a trusted Worker; authored modules receive no host bindings. */
export interface WorkerdAppApi {
  cancel(): Promise<void>;
  compile(input: string): Promise<string>;
  /**
   * GET `path` on the npm registry builds install from, as builds read it: the apps Worker's
   * global `fetch`, with no header and no redirect followed. The registry's status and body, or
   * 502 when it was not reached, and 400 for a path that is not absolute.
   */
  readRegistry(path: string): Promise<{ readonly status: number; readonly body: string }>;
  invoke(input: string, callbacks: AppHostCallbacks): Promise<string>;
}
/** Background runs use finite host requests; no step callback or Promise lives in Node. */
export const WorkflowHostCommand = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("prepare"), run: WorkflowRunId }),
  /** The run's build, read only when the runner cold-starts the run's Worker. */
  Schema.Struct({ operation: Schema.Literal("load"), run: WorkflowRunId }),
  Schema.Struct({ operation: Schema.Literal("context"), run: WorkflowRunId }),
  Schema.Struct({
    operation: Schema.Literal("invoke"),
    run: WorkflowRunId,
    kind: Schema.Literals(["query", "mutation"]),
    name: Schema.NonEmptyString,
    input: WorkflowValue,
    stepId: Schema.NonEmptyString,
    timeout: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({ operation: Schema.Literal("control"), run: WorkflowRunId, command: Schema.Json }),
  Schema.Struct({
    operation: Schema.Literal("finish"),
    run: WorkflowRunId,
    result: Schema.Union([
      Schema.Struct({ ok: Schema.Literal(true), output: WorkflowValue }),
      Schema.Struct({
        ok: Schema.Literal(false),
        error: Schema.NonEmptyString,
        detail: Schema.optionalKey(WorkflowRunFailure),
      }),
    ]),
  }),
]);
export type WorkflowHostCommand = typeof WorkflowHostCommand.Type;
/** A completed run can return immediately even if the engine lost its final checkpoint. */
export const PreparedWorkflow = Schema.Union([
  Schema.Struct({ state: Schema.Literal("complete"), output: WorkflowValue }),
  Schema.Struct({
    state: Schema.Literal("execute"),
    seed: WorkflowSeed,
    accounts: RunnerAccounts,
  }),
]);
