import { Cause, Data, Effect, ErrorReporter, Option, Schema, SchemaAST } from "effect";
import { HttpServerResponse } from "effect/http";
import { McpSchema } from "effect/ai";
import {
  AppEvaluationFailed,
  CallFailure,
  callFailurePresentation,
  hostObservedEvaluation,
  isNewFormatFailure,
  ToolCallFailed,
  ToolListingBusy,
  ToolListingTimedOut,
  ToolSearchStale,
  ToolSearchUnavailable,
} from "@executor-js/sdk/core";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import { recordedMessage } from "@executor-js/utils/recorded-message";
import { truncateWholeCharacters as bounded } from "./truncate.ts";
import { maxApiErrorInstructionsLength, maxApiErrorMessageLength } from "apps/contracts";
import type { CodeMode } from "@opencode-ai/codemode";
import {
  AppDiscoveryTimedOut,
  FailureReference,
  McpErrorResponse,
  type McpFailurePhase,
  ToolNotRunYet,
} from "../contracts/execute.ts";

const encodeResponse = Schema.encodeSync(Schema.fromJsonString(McpErrorResponse));

class RestOfCallFailed extends Data.TaggedError("RestOfCallFailed")<{
  readonly cause: Error;
  readonly readOnly: boolean;
}> {}

export const restOfCallFailed = (cause: Error, readOnly: boolean): Error =>
  ("mayHaveWritten" in cause && cause.mayHaveWritten === true) ||
  (readOnly && Schema.is(ToolCallFailed)(cause))
    ? cause
    : new RestOfCallFailed({
        cause: Schema.is(ToolNotRunYet)(cause)
          ? new ToolNotRunYet({ megabytes: cause.megabytes, seconds: cause.seconds, rest: true })
          : cause,
        readOnly,
      });

const askedBefore = (readOnly: boolean) =>
  `This describes only the rest of the call: the part before the tool's question had already run${readOnly ? "." : " and may have changed data. Do not repeat the call automatically: check the current state first, and ask the user before you repeat a change."}`;

const restOfCall = ({ cause, readOnly }: RestOfCallFailed): Option.Option<McpErrorResponse> =>
  presentation(cause).pipe(
    Option.map((response) => {
      const note = askedBefore(readOnly);
      const said = bounded(response.message.trimEnd(), maxApiErrorMessageLength - note.length - 2);
      const message = `${said}${/[.!?…]$/u.test(said) ? "" : "."} ${note}`;
      return readOnly ? { ...response, message } : withoutRetry({ ...response, message });
    }),
  );

const presentation = (error: Error): Option.Option<McpErrorResponse> => {
  if (error instanceof RestOfCallFailed) return restOfCall(error);
  const schema = error.constructor;
  if (!Schema.isSchema(schema)) return Option.none();
  const call = Schema.is(CallFailure)(error) ? error : undefined;
  const product = UserFacingError.is(error) ? error : undefined;
  const presented = call === undefined ? product : callFailurePresentation(call);
  if (presented === undefined) return Option.none();
  const failed = Schema.is(ToolCallFailed)(error) ? error : undefined;
  const declared = failed?.response;
  const newFormat = isNewFormatFailure(error);

  return Schema.decodeUnknownOption(McpErrorResponse)({
    code: declared?.code ?? call?._tag ?? product?.code,
    status:
      declared !== undefined
        ? declared.status
        : failed?.stopped?.tag === "FirstResponseTimeout"
          ? 504
          : SchemaAST.resolveAt<number>("httpApiStatus")(schema.ast),
    message: bounded(presented.description, maxApiErrorMessageLength),
    ...(newFormat
      ? { retryable: false }
      : {
          recovery: {
            action: presented.recovery.action,
            instructions: bounded(presented.recovery.instructions, maxApiErrorInstructionsLength),
          },
          retryable: presented.retryable ?? false,
        }),
  });
};
export interface FailureSite {
  readonly operation: "discover" | "call";
  readonly reference: string | undefined;
  readonly othersMayHaveRun?: boolean;
}
export const failureReference: Effect.Effect<string | undefined> = Effect.option(
  Effect.currentSpan,
).pipe(
  Effect.map((span) =>
    Option.isSome(span) && Schema.is(FailureReference)(span.value.traceId)
      ? span.value.traceId
      : undefined,
  ),
);
const phaseOf = (error: Error, operation: FailureSite["operation"]): McpFailurePhase => {
  if (Schema.is(AppEvaluationFailed)(error) && hostObservedEvaluation(error)) return "evaluate";
  if (
    Schema.is(ToolListingTimedOut)(error) ||
    Schema.is(ToolListingBusy)(error) ||
    Schema.is(AppDiscoveryTimedOut)(error) ||
    Schema.is(ToolSearchUnavailable)(error) ||
    Schema.is(ToolSearchStale)(error)
  )
    return "discover";
  return operation;
};
const withoutRetry = ({ recovery: _recovery, ...response }: McpErrorResponse) => ({
  ...response,
  retryable: false,
});
const located = (error: Error, site: FailureSite): Option.Option<McpErrorResponse> =>
  presentation(error).pipe(
    Option.map((response) => ({
      ...(site.othersMayHaveRun === true ? withoutRetry(response) : response),
      phase: phaseOf(error, site.operation),
      ...(site.reference === undefined ? {} : { reference: site.reference }),
    })),
  );
const identifier = (error: Error): string => {
  if (error instanceof RestOfCallFailed)
    return `${identifier(error.cause)}. ${askedBefore(error.readOnly)}`;
  const schema = error.constructor;
  return Schema.isSchema(schema) ? (SchemaAST.resolveIdentifier(schema.ast) ?? "Error") : "Error";
};
export const reportFailure = (error: Error): Effect.Effect<void> =>
  ErrorReporter.report(Cause.fail(error));
const summary = ({
  code,
  status,
  message,
  recovery,
  retryable,
  phase,
  reference,
}: McpErrorResponse) =>
  `${code} (HTTP ${status}): ${message}${recovery === undefined ? "" : ` Recovery: ${recovery.action} Retryable (unchanged call): ${retryable ? "yes" : "no"}.`}${phase === undefined ? "" : ` Phase: ${phase}.`}${reference === undefined ? "" : ` Reference: ${reference}.`}`;

export const diagnostic = (error: Error, site: FailureSite): string =>
  Option.match(located(error, site), {
    onSome: encodeResponse,
    onNone: () => identifier(error),
  });

export const diagnosticSummary = (error: Error, site: FailureSite): string =>
  Option.match(located(error, site), { onSome: summary, onNone: () => identifier(error) });

export interface ExplainedFailure {
  readonly text: string;
  readonly retryable: boolean;
  readonly recovers: boolean;
}
export const explainedFailure = (error: Error, site: FailureSite): ExplainedFailure =>
  Option.match(located(error, site), {
    onSome: (response) => ({
      text: summary(response),
      retryable: response.retryable,
      recovers: response.recovery !== undefined,
    }),
    onNone: () => {
      const said = recordedMessage(error) ?? "Executor could not complete this request";
      const status = SchemaAST.resolveAt<number>("httpApiStatus")(
        Schema.isSchema(error.constructor) ? error.constructor.ast : Schema.Unknown.ast,
      );
      const retryable = status === undefined || status >= 500;
      return {
        text: `${identifier(error)}: ${said.replace(/\.$/u, "")}. Retryable (unchanged call): ${retryable ? "yes" : "no"}.${site.reference === undefined ? "" : ` Reference: ${site.reference}.`}`,
        retryable,
        recovers: false,
      };
    },
  });

export const refusedMcpRequest = (
  error: UserFacingError,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Option.match(presentation(error), {
    onNone: () => Effect.die(new Error(`${error.code} has no valid API presentation`)),
    onSome: (response) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: McpSchema.INVALID_REQUEST_ERROR_CODE,
              message: summary(response),
              data: response,
            },
          },
          { status: response.status },
        ),
      ),
  });

export const executionDiagnostic = <A extends CodeMode.Result>(execution: A) =>
  execution.ok ? execution : { ...execution, error: failureDetail(execution.error) };

export const failureDetail = <A extends Pick<CodeMode.Diagnostic, "kind" | "message">>(
  error: A,
) => {
  if (error.kind !== "ToolFailure" && error.kind !== "ExecutionFailure") return error;
  const response = Schema.decodeUnknownOption(Schema.fromJsonString(McpErrorResponse))(
    error.message,
  );
  if (Option.isNone(response)) return error;
  return { ...error, message: summary(response.value), response: response.value };
};
