import { Option, Schema } from "effect";

const answered = { status: Schema.Finite };
const except = (...names: ReadonlyArray<string>) =>
  Schema.String.check(Schema.makeFilter((name) => !names.includes(name)));
const appError = Schema.Struct({
  source: Schema.Literals(["app", "service"]),
  errorName: Schema.optional(except("NetworkRefused")),
});
const refusal = Schema.Struct(answered);
const absent = Schema.optional(Schema.Undefined);

const Expected = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal("AppProviderFailed"), ...answered }),
  Schema.Struct({
    _tag: Schema.Literal("OAuthRenewalFailed"),
    reason: except("incompatible_response"),
    cause: refusal,
  }),
  Schema.Struct({
    _tag: Schema.Literal("OAuthRenewalFailed"),
    reason: Schema.Literal("incompatible_response"),
    cause: Schema.Struct({
      status: Schema.Finite.check(Schema.isBetween({ minimum: 400, maximum: 499 })),
    }),
  }),
  Schema.Struct({
    _tag: Schema.Literal("AppEvaluationFailed"),
    runtime: absent,
    failure: Schema.optional(appError),
    mcp: Schema.optional(refusal),
  }).check(Schema.makeFilter(({ failure, mcp }) => (failure ?? mcp) !== undefined)),
  Schema.Struct({
    _tag: Schema.Literal("AppEvaluationFailed"),
    runtime: absent,
    failure: absent,
    skillFile: Schema.Struct({ file: Schema.NonEmptyString }),
  }),
  Schema.Struct({
    _tag: Schema.Literal("ToolCallFailed"),
    stopped: absent,
    notSent: absent,
    rpcLimitMatched: absent,
    failure: Schema.optional(appError),
    mcp: Schema.optional(refusal),
  }).check(Schema.makeFilter(({ failure, mcp }) => (failure ?? mcp) !== undefined)),
  Schema.Struct({
    _tag: Schema.Literal("WorkflowFailure"),
    reason: Schema.Literal("execution"),
    errorName: except("CacheError", "DatabaseLimitExceeded", "NetworkRefused"),
  }),
  Schema.Struct({
    _tag: Schema.Literal("ProtocolError"),
    data: Schema.Struct({
      page: Schema.Literals(["not-found", "app-error", "unreadable"]),
    }),
  }),
  Schema.Struct({
    name: Schema.Literal("AbortError"),
    message: Schema.Literal("The client has disconnected"),
  }),
]);
const isExpected = Option.liftThrowable(Schema.decodeUnknownSync(Expected));

export const expectedFailure = (error: unknown) => Option.isSome(isExpected(error));

export const sampleOf = 100;
