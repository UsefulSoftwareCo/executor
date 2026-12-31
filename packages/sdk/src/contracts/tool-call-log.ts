import { Schema } from "effect";
import { App } from "./apps.ts";
import { AppId, Cursor, ToolName } from "./shared.ts";
import { ToolKind } from "./tools.ts";

export const ToolCallId = Schema.String.check(
  Schema.isPattern(/^call_[0-9a-hjkmnp-tv-z]{14}$/u),
).pipe(Schema.brand("ToolCallId"));
export type ToolCallId = typeof ToolCallId.Type;

export const ToolCallSource = Schema.Literals([
  "agent",
  "api-key",
  "dashboard",
  "schedule",
  "webhook",
  "workflow",
]);
export type ToolCallSource = typeof ToolCallSource.Type;

export interface ToolCallCaller {
  readonly source: ToolCallSource;
  readonly sourceId?: string | undefined;
  readonly session?: string | undefined;
  readonly execution?: string | undefined;
}

export const ToolCallStatus = Schema.Literals([
  "awaiting-approval",
  "succeeded",
  "failed",
  "denied",
  "expired",
]);
export type ToolCallStatus = typeof ToolCallStatus.Type;
export const ToolCallKindFilter = Schema.Literals([...ToolKind.literals, "unrecorded"]);
export type ToolCallKindFilter = typeof ToolCallKindFilter.Type;
export const ToolCallRange = Schema.Literals(["24h", "7d", "30d"]);
export type ToolCallRange = typeof ToolCallRange.Type;
export const toolCallRetentionDays = 30;
export const toolCallCountLimit = 10_000;
export const toolCallFilterChoices = 200;
export const toolCallPage = { default: 50, maximum: 200 } as const;

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(256));
export const ToolCallQuery = Schema.Struct({
  range: Schema.optional(ToolCallRange),
  member: Schema.optional(Text),
  app: Schema.optional(AppId),
  tool: Schema.optional(ToolName),
  kind: Schema.optional(ToolCallKindFilter),
  status: Schema.optional(ToolCallStatus),
  source: Schema.optional(ToolCallSource),
  agent: Schema.optional(Text),
  connection: Schema.optional(Text),
  session: Schema.optional(Text),
  run: Schema.optional(Text),
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  cursor: Schema.optional(Cursor),
  limit: Schema.optional(
    Schema.NumberFromString.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 1, maximum: toolCallPage.maximum }),
    ),
  ),
});
export type ToolCallQuery = typeof ToolCallQuery.Type;

export const ToolCallPerson = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  member: Schema.Boolean,
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  image: Schema.NullOr(Schema.String),
});
export const ToolCall = Schema.Struct({
  id: ToolCallId,
  startedAt: Schema.Date,
  member: Schema.NullOr(ToolCallPerson),
  source: Schema.Struct({
    kind: ToolCallSource,
    id: Schema.NullOr(Schema.String),
    name: Schema.NullOr(Schema.String),
    icon: Schema.NullOr(Schema.String),
  }),
  connection: Schema.NullOr(
    Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) }),
  ),
  session: Schema.NullOr(Schema.String),
  run: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      calls: Schema.Int,
    }),
  ),
  app: Schema.Struct({
    id: AppId,
    name: Schema.NullOr(Schema.String),
  }),
  tool: Schema.NullOr(Schema.String),
  kind: Schema.NullOr(ToolKind),
  accounts: Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(Schema.String),
      name: Schema.NullOr(Schema.String),
    }),
  ),
  status: ToolCallStatus,
  errorType: Schema.NullOr(Schema.String),
  statusCode: Schema.NullOr(Schema.Int),
  approval: Schema.NullOr(
    Schema.Struct({
      decision: Schema.Literals(["pending", "approved", "denied", "expired"]),
      expiresAt: Schema.Date,
      decidedBy: Schema.NullOr(ToolCallPerson),
      decidedAt: Schema.NullOr(Schema.Date),
    }),
  ),
  durationMs: Schema.NullOr(Schema.Int),
  version: Schema.NullOr(Schema.String),
});
export type ToolCall = typeof ToolCall.Type;
export const ToolCallPage = Schema.Struct({
  items: Schema.Array(ToolCall),
  next: Schema.optional(Cursor),
  /** Set when the read stopped before the end of the range: only calls since then were checked. */
  searchedTo: Schema.optional(Schema.Date),
  /** How many calls match; at least this many when totalCapped. */
  total: Schema.Int,
  totalCapped: Schema.Boolean,
  apps: Schema.Array(App),
});
export type ToolCallPage = typeof ToolCallPage.Type;
export const ToolCallFilters = Schema.Struct({
  members: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.NullOr(Schema.String),
      email: Schema.NullOr(Schema.String),
      image: Schema.NullOr(Schema.String),
    }),
  ),
  apps: Schema.Array(Schema.Struct({ id: AppId, name: Schema.NullOr(Schema.String) })),
  agents: Schema.Array(
    Schema.Struct({
      source: ToolCallSource,
      id: Schema.String,
      name: Schema.NullOr(Schema.String),
      icon: Schema.NullOr(Schema.String),
    }),
  ),
  connections: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) }),
  ),
  appRecords: Schema.Array(App),
});
export type ToolCallFilters = typeof ToolCallFilters.Type;
