import { Cause, Clock, Context, Effect, Exit, Fiber, Match, Option, Schema } from "effect";
import { invocationEntries, type AppAccounts } from "../contracts/apps.ts";
import type { AppId, ApprovalRequestId, ToolName, VersionId } from "../contracts/shared.ts";
import { invocationAccounts } from "./linked-accounts.ts";
import {
  AppProviderFailed,
  ToolBlocked,
  ToolCallFailed,
  ToolCallKindObserved,
  type ToolCallResult,
  type ToolKind,
  type ToolPending,
  type ToolResumeResult,
} from "../contracts/tools.ts";
import { ToolCallId, type ToolCallCaller } from "../contracts/tool-call-log.ts";

const referenceAlphabet = "0123456789abcdefghjkmnpqrstvwxyz";
export const mintToolCallId = Effect.sync(() => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(14));
  let id = "call_";
  for (const byte of bytes) id += referenceAlphabet[byte & 31];
  return ToolCallId.make(id);
});

export interface ToolCallDetails {
  version?: VersionId | undefined;
  kind?: ToolKind | undefined;
  accounts?: AppAccounts | undefined;
}
const LoggedCallDetails = Context.Reference<ToolCallDetails | undefined>(
  "executor/LoggedCallDetails",
  { defaultValue: () => undefined },
);
export const recordCallDetails = (details: ToolCallDetails) =>
  Effect.map(LoggedCallDetails, (current) => {
    if (current !== undefined) Object.assign(current, details);
  });

export interface ToolCallEnding {
  readonly status: "awaiting-approval" | "succeeded" | "failed" | "denied" | "expired";
  readonly errorType?: string | undefined;
  readonly statusCode?: number | undefined;
  readonly approval?: { readonly id: ApprovalRequestId; readonly expiresAt: number } | undefined;
}

const ErrorTag = Schema.Struct({
  _tag: Schema.String.check(Schema.isPattern(/^[A-Z][A-Za-z0-9]{0,79}$/u)),
});
const serviceStatus = (error: unknown): number | undefined => {
  const status = Schema.is(AppProviderFailed)(error)
    ? error.status
    : Schema.is(ToolCallFailed)(error)
      ? (error.response?.status ?? error.mcp?.status)
      : undefined;
  return status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : undefined;
};
const failed = (error: unknown): ToolCallEnding => ({
  status: Schema.is(ToolBlocked)(error) ? "denied" : "failed",
  errorType: Schema.is(ErrorTag)(error) ? error._tag : "UnrecognizedFailure",
  statusCode: serviceStatus(error),
});
const endedWith = (cause: Cause.Cause<unknown>): ToolCallEnding => {
  if (Cause.hasInterrupts(cause)) return { status: "failed", errorType: "Interrupted" };
  const error = Cause.findErrorOption(cause);
  return Option.isSome(error) ? failed(error.value) : { status: "failed", errorType: "Defect" };
};
const completed = (result: { readonly toolError?: true | undefined }): ToolCallEnding =>
  result.toolError === true
    ? { status: "failed", errorType: "McpToolError" }
    : { status: "succeeded" };

export interface ToolCallRow {
  readonly id: ToolCallId;
  readonly caller: ToolCallCaller;
  readonly app: AppId;
  readonly tool: ToolName;
  readonly details: ToolCallDetails;
  readonly ending: ToolCallEnding;
  readonly approval?: { readonly id: ApprovalRequestId; readonly expiresAt: number } | undefined;
  readonly startedAt: number;
  readonly durationMs: number;
  readonly traceId: string | undefined;
}

export const toolCallNameLength = 200;
export const recordedToolName = (row: ToolCallRow) =>
  row.ending.errorType === "ToolNotFound" ? null : row.tool.slice(0, toolCallNameLength);

export const toolCallAccountIds = (accounts: AppAccounts | undefined) => [
  ...new Set((accounts === undefined ? [] : invocationEntries(accounts)).flatMap(([, ids]) => ids)),
];

export type ToolKindLookup = Fiber.Fiber<ToolKind | undefined>;

export const foundKind = (lookup: ToolKindLookup) => {
  const exit = lookup.pollUnsafe();
  return exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
};

export const awaitKind = (lookup: ToolKindLookup) =>
  Fiber.await(lookup).pipe(
    Effect.map(() => foundKind(lookup)),
    Effect.onInterrupt(() => Fiber.interrupt(lookup)),
  );

export interface ToolCallLogStore<R> {
  readonly insert: (
    row: ToolCallRow,
    wait: boolean,
    lookup: ToolKindLookup | undefined,
  ) => Effect.Effect<ToolCallId | undefined, never, R>;
  readonly resume: (
    requestId: ApprovalRequestId,
    ending: ToolCallEnding,
    startedAt: number,
    wait: boolean,
  ) => Effect.Effect<ToolCallId | undefined, never, R>;
}

export interface LoggedCall<A, E> {
  readonly exit: Exit.Exit<A, E>;
  readonly reference: ToolCallId | undefined;
}

const traceId = Effect.currentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => undefined),
);

const rowOf = <E>(
  exit: Exit.Exit<ToolCallResult, E>,
  approvals: boolean,
  base: Omit<ToolCallRow, "ending" | "approval">,
): ToolCallRow => {
  if (Exit.isFailure(exit)) return { ...base, ending: endedWith(exit.cause) };
  const result = exit.value;
  if (result.status === "completed") return { ...base, ending: completed(result) };
  const details = {
    ...base.details,
    version: result.invocation.version,
    kind: result.invocation.kind ?? base.details.kind,
    accounts: invocationAccounts(result.invocation),
  };
  return approvals
    ? {
        ...base,
        details,
        ending: { status: "awaiting-approval" },
        approval: { id: result.requestId, expiresAt: result.expiresAt },
      }
    : { ...base, details, ending: { status: "failed", errorType: "ToolApprovalRequired" } };
};

export const loggedToolCall = <E, R, S>(
  store: ToolCallLogStore<S>,
  caller: ToolCallCaller | undefined,
  call: { readonly app: AppId; readonly tool: ToolName; readonly kind?: ToolKind | undefined },
  approvals: boolean,
  work: Effect.Effect<ToolCallResult, E, R>,
) =>
  Effect.gen(function* () {
    if (caller === undefined) {
      yield* Effect.logError("A tool call has no caller to log it under");
      const unlogged: LoggedCall<ToolCallResult, E> = {
        exit: yield* Effect.exit(work),
        reference: undefined,
      };
      return unlogged;
    }
    const id = yield* mintToolCallId;
    const startedAt = yield* Clock.currentTimeMillis;
    const details: ToolCallDetails = { kind: call.kind };
    let reference: ToolCallId | undefined;
    let lookup: ToolKindLookup | undefined;
    const exit = yield* work.pipe(
      Effect.provideService(LoggedCallDetails, details),
      Effect.provideService(ToolCallKindObserved, {
        known: (kind) => {
          details.kind = kind;
        },
        looking: (started) => {
          lookup = started;
        },
      }),
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          if (lookup !== undefined) details.kind ??= foundKind(lookup);
          const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - startedAt);
          const row = rowOf(exit, approvals, {
            id,
            caller,
            app: call.app,
            tool: call.tool,
            details,
            startedAt,
            durationMs,
            traceId: yield* traceId,
          });
          const interrupted = Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause);
          const wait = !interrupted && row.ending.status !== "succeeded";
          const looking = row.details.kind === undefined && lookup?.pollUnsafe() === undefined;
          if (!looking) lookup?.interruptUnsafe();
          const stored = yield* store.insert(row, wait, looking ? lookup : undefined);
          if (wait) reference = stored;
        }),
      ),
      Effect.exit,
    );
    const logged: LoggedCall<ToolCallResult, E> = { exit, reference };
    return logged;
  });

const resumedEnding = (
  result: ToolResumeResult | typeof ToolPending.Type,
): ToolCallEnding | undefined =>
  Match.value(result).pipe(
    Match.when({ status: "approval-required" }, ({ requestId, expiresAt }): ToolCallEnding => ({
      status: "awaiting-approval",
      approval: { id: requestId, expiresAt },
    })),
    Match.when({ status: "completed" }, completed),
    Match.when({ status: "denied" }, (): ToolCallEnding => ({ status: "denied" })),
    Match.when({ status: "cancelled" }, (): ToolCallEnding => ({ status: "denied" })),
    Match.when({ status: "already-consumed" }, () => undefined),
    Match.when({ status: "failed", reason: "expired" }, (): ToolCallEnding => ({
      status: "expired",
    })),
    Match.when({ status: "failed", reason: "context-changed" }, (): ToolCallEnding => ({
      status: "failed",
      errorType: "ApprovalUnavailable",
    })),
    Match.when({ status: "failed", reason: "execution-failed" }, ({ error }) => failed(error)),
    Match.exhaustive,
  );

export const loggedToolResume = <A extends ToolResumeResult | typeof ToolPending.Type, E, R, S>(
  store: ToolCallLogStore<S>,
  requestId: ApprovalRequestId,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const exit = yield* Effect.exit(work);
    const ending = Exit.isSuccess(exit) ? resumedEnding(exit.value) : undefined;
    let reference: ToolCallId | undefined;
    if (ending !== undefined) {
      const wait = ending.status !== "succeeded";
      const stored = yield* store.resume(requestId, ending, startedAt, wait);
      if (wait) reference = stored;
    }
    const logged: LoggedCall<A, E> = { exit, reference };
    return logged;
  });
