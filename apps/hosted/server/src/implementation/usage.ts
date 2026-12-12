import { Cause, Effect, Exit, Option, Predicate, Schema } from "effect";
import { FileTransferHost } from "@executor-js/sdk/blobs";
import { CurrentTask } from "@executor-js/mcp";
import type { AutomationToolCall, AutomationToolObservation } from "@executor-js/sdk/scheduling";
import { toolCompletion } from "@executor-js/telemetry/product-analytics";
import { CurrentUserId, CurrentPrincipal } from "../contracts/auth.ts";
import { CurrentMcpGrant } from "../contracts/mcp.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { CurrentOrganization } from "../contracts/organization.ts";
import { patGrantOf } from "./pat-grants.ts";
import { CurrentUsage, usageFailure } from "../contracts/product-analytics.ts";
import { CurrentApiKey, UsageStore, type UsageOutcome } from "../contracts/usage.ts";
import { recordingSettings } from "./task-insights-settings.ts";
import { storedArguments } from "./task-arguments.ts";
import { prepareResponse, saveResponseMedia, unsavedMedia } from "./task-responses.ts";

const sourceLabels: Record<string, string> = {
  dashboard: "Dashboard",
  api: "API",
  mcp: "MCP client",
  app_ui: "App",
  schedule: "Schedule",
  workflow: "Workflow",
};

export const recordToolCall = (call: {
  readonly appId: string | undefined;
  readonly toolName: string | undefined;
  readonly outcome: UsageOutcome;
  readonly errorType?: string | undefined;
  readonly durationMs: number;

  readonly startedAt?: number | undefined;

  readonly arguments?: unknown;

  readonly response?: { readonly value: unknown } | undefined;
}) =>
  Effect.gen(function* () {
    const store = yield* UsageStore;
    if (!store.available) return;
    const usage = yield* CurrentUsage;
    const appId = call.appId ?? usage.app_id;
    const toolName = call.toolName ?? usage.tool_name;
    const userId = yield* CurrentUserId;
    const organization = yield* Effect.serviceOption(CurrentOrganization);
    if (appId === undefined || toolName === undefined || userId === undefined) return;
    if (Option.isNone(organization)) return;
    const grant = yield* CurrentMcpGrant;

    const patKey = grant === undefined ? Option.none() : patGrantOf(grant);
    const key = Option.isSome(patKey) ? patKey.value.token : yield* CurrentApiKey;
    const oauthGrant = Option.isSome(patKey) ? undefined : grant;
    const principal = yield* Effect.serviceOption(CurrentPrincipal);
    const fallback = usage.client_name ?? sourceLabels[usage.source] ?? "Unknown";
    const [agentKey, agentLabel] =
      oauthGrant !== undefined
        ? [`grant:${oauthGrant}`, fallback]
        : key !== undefined
          ? [`apikey:${key}`, usage.client_name ?? "API key"]
          : [
              `user:${userId}`,
              Option.isSome(principal) && principal.value.name !== ""
                ? principal.value.name
                : fallback,
            ];
    const task = yield* CurrentTask;
    const organizationId = organization.value.organization;
    const response = call.response;
    const record = (storedResponse: string | undefined, args: string | undefined) =>
      store.record({
        at: new Date(call.startedAt ?? Date.now()),
        organizationId,
        userId,
        agentKey,
        agentLabel: agentLabel.slice(0, 200),
        source: usage.source,
        appId,
        toolName,
        outcome: call.outcome,
        ...(call.errorType === undefined ? {} : { errorType: call.errorType }),
        durationMs: call.durationMs,
        ...(task?.taskId === undefined ? {} : { taskId: task.taskId }),
        ...(task?.sessionId == null ? {} : { mcpSessionId: task.sessionId }),
        ...(task === undefined ? {} : { runId: task.runId }),
        ...(args === undefined ? {} : { arguments: args }),
        ...(storedResponse === undefined ? {} : { response: storedResponse }),
      });

    if (task === undefined || (call.arguments === undefined && response === undefined))
      return yield* record(undefined, undefined);
    const initialSettings = yield* store.withRecordingLock(
      organizationId,
      Effect.gen(function* () {
        const settings = yield* recordingSettings(organizationId);
        if (response !== undefined && settings.recordResponses) return settings;
        const args =
          settings.recordArguments === true
            ? storedArguments(call.arguments, settings.extraMaskedKeys)
            : undefined;
        yield* record(undefined, args);
        return undefined;
      }),
    );
    if (initialSettings === undefined || response === undefined) return;

    const executor = yield* Effect.serviceOption(HostedExecutor);
    const transfer = Option.isNone(executor)
      ? undefined
      : yield* executor.value.pipe(
          Effect.map((found) => found[FileTransferHost]),
          Effect.orElseSucceed(() => undefined),
        );
    const limit = transfer?.userContent.policy.maxFileBytes ?? 0;
    const prepared = yield* Effect.try(() =>
      prepareResponse(response.value, {
        organization: organizationId,
        extraKeys: initialSettings.extraMaskedKeys,
        limit,
      }),
    ).pipe(Effect.option);
    const writeWithCurrentSettings = (saveMedia: boolean) =>
      store.withRecordingLock(
        organizationId,
        Effect.gen(function* () {
          const current = yield* recordingSettings(organizationId);
          const args =
            current.recordArguments === true
              ? storedArguments(call.arguments, current.extraMaskedKeys)
              : undefined;
          let storedResponse: string | undefined;
          if (current.recordResponses) {
            const latest = yield* Effect.try(() =>
              prepareResponse(response.value, {
                organization: organizationId,
                extraKeys: current.extraMaskedKeys,
                limit,
              }),
            ).pipe(Effect.option);
            if (Option.isSome(latest)) {
              const mediaValues =
                saveMedia && transfer !== undefined
                  ? yield* saveResponseMedia({
                      transfer,
                      organization: organizationId,
                      owner: organization.value.owner,
                      appId,
                      media: latest.value.media,
                    })
                  : latest.value.media.map((item) => unsavedMedia(item.contentType, item.size));
              storedResponse = latest.value.finish(mediaValues);
            }
          }
          yield* record(storedResponse, args);
        }),
      );

    if (Option.isNone(prepared)) return yield* writeWithCurrentSettings(false);
    const { media } = prepared.value;

    if (media.length === 0 || transfer === undefined) return yield* writeWithCurrentSettings(false);

    yield* writeWithCurrentSettings(true).pipe(
      Effect.catchCause(() => Effect.logWarning("A tool response could not be recorded")),
      Effect.forkDetach,
    );
  });

const notRun = new Set([
  "HostToolApprovalRequired",
  "HostToolBlocked",
  "HostToolNotFound",
  "HostKindMismatch",
  "HostInputInvalid",
]);

const automationResult = (
  call: AutomationToolCall,
): { readonly outcome?: UsageOutcome; readonly error_type?: string } | undefined => {
  if (Exit.isFailure(call.exit)) {
    const error = Cause.findErrorOption(call.exit.cause);
    if (
      Option.isSome(error) &&
      notRun.has(Predicate.hasProperty(error.value, "_tag") ? String(error.value._tag) : "")
    )
      return undefined;
    return usageFailure(call.exit.cause);
  }
  if (call.source === "workflow") return { outcome: "success" };

  const result = Schema.decodeUnknownOption(
    Schema.Struct({
      status: Schema.String,
      toolError: Schema.optional(Schema.Boolean),
      reason: Schema.optional(Schema.String),
    }),
  )(call.exit.value);
  if (Option.isNone(result)) return undefined;
  const { status, reason } = result.value;
  if (status === "approval-required" || status === "already-consumed") return undefined;
  if (status === "failed" && reason === "expired") return undefined;
  return toolCompletion(result.value);
};

export const automationUsage = (
  store: typeof UsageStore.Service,
): typeof AutomationToolObservation.Service => ({
  completed: (call) =>
    Effect.suspend(() => {
      if (!store.available || !call.owner.startsWith("organization:")) return Effect.void;
      const result = automationResult(call);
      if (result?.outcome === undefined) return Effect.void;
      return store.record({
        at: new Date(Date.now() - call.durationMs),
        organizationId: call.owner.slice("organization:".length),
        userId: call.actor ?? "",
        agentKey: `${call.source}:${call.automation.id}`,
        agentLabel: call.automation.name.slice(0, 200),
        source: call.source,
        appId: call.app,
        toolName: call.tool,
        outcome: result.outcome,
        ...(result.error_type === undefined ? {} : { errorType: result.error_type }),
        durationMs: call.durationMs,
        ...(call.runId === undefined ? {} : { runId: call.runId }),
      });
    }).pipe(Effect.catchCause(() => Effect.void)),
});
