import { Schema } from "effect";
export class AppClientError extends Schema.TaggedError<AppClientError>()("AppClientError", {
  reason: Schema.Literals(["authentication", "forbidden"]),
}) {}

export const HostRecovery = Schema.Struct({
  action: Schema.String,
  instructions: Schema.String,
});

export class HostRequestFailed extends Schema.TaggedError<HostRequestFailed>()(
  "HostRequestFailed",
  {
    reason: Schema.Literals(["network", "status", "response"]),
    method: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Int),
    answer: Schema.optional(
      Schema.Struct({
        code: Schema.String,
        message: Schema.String,
        recovery: Schema.optional(HostRecovery),
      }),
    ),
  },
) {}

export class SourceOutputNotEmpty extends Schema.TaggedError<SourceOutputNotEmpty>()(
  "SourceOutputNotEmpty",
  { directory: Schema.String },
) {}

export class SourceRejected extends Schema.TaggedError<SourceRejected>()("SourceRejected", {
  reason: Schema.Literals(["files", "bytes", "binary", "invalid"]),
  detail: Schema.String,
  paths: Schema.Array(Schema.String),
}) {}

export class DomainClaimRefused extends Schema.TaggedError<DomainClaimRefused>()(
  "DomainClaimRefused",
  {
    domain: Schema.String,
    reason: Schema.String,
    message: Schema.String,
    expectedDid: Schema.optional(Schema.String),
    actualDid: Schema.optional(Schema.String),
  },
) {}

export class LoginFailed extends Schema.TaggedError<LoginFailed>()("LoginFailed", {
  reason: Schema.Literals([
    "host",
    "unsupported",
    "registration",
    "denied",
    "expired",
    "token",
    "storage",
  ]),
}) {}

export class SignOutUnconfirmed extends Schema.TaggedError<SignOutUnconfirmed>()(
  "SignOutUnconfirmed",
  { host: Schema.String, profile: Schema.String },
) {}

export class SignInStateInvalid extends Schema.TaggedError<SignInStateInvalid>()(
  "SignInStateInvalid",
  { file: Schema.String },
) {}

export class HeaderVariableUnset extends Schema.TaggedError<HeaderVariableUnset>()(
  "HeaderVariableUnset",
  { host: Schema.String, header: Schema.String, variable: Schema.String },
) {}

export class ToolsSignInRequired extends Schema.TaggedError<ToolsSignInRequired>()(
  "ToolsSignInRequired",
  { host: Schema.optional(Schema.String), profile: Schema.optional(Schema.String) },
) {}

export class ToolCallRefused extends Schema.TaggedError<ToolCallRefused>()("ToolCallRefused", {
  tool: Schema.String,
  reason: Schema.Literals(["tool", "protocol"]),
  code: Schema.optional(Schema.Int),
  message: Schema.String,
}) {}

export class ToolInputInvalid extends Schema.TaggedError<ToolInputInvalid>()("ToolInputInvalid", {
  message: Schema.String,
}) {}

export class WhoamiUnavailable extends Schema.TaggedError<WhoamiUnavailable>()(
  "WhoamiUnavailable",
  { host: Schema.String },
) {}

export class ApprovalsTooLoose extends Schema.TaggedError<ApprovalsTooLoose>()(
  "ApprovalsTooLoose",
  { message: Schema.String },
) {}

export class McpCommandFailed extends Schema.TaggedError<McpCommandFailed>()("McpCommandFailed", {
  failure: Schema.Unknown,
}) {}

export class PageNotBuiltLocally extends Schema.TaggedError<PageNotBuiltLocally>()(
  "PageNotBuiltLocally",
  {
    reason: Schema.Literals(["runner", "dependencies", "build"]),
    detail: Schema.String,
  },
) {}
