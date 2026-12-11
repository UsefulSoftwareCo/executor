/**
 * Host protocol 14: protocol 13 plus underscored credential hosts, setup help on auth methods
 * (`guide`, `clientGuide`), and `pkce: false` on declared authorization-code methods.
 *
 * Released and frozen like the earlier ones: `bun run check` compares `protocol14` with
 * `packages/apps/protocols/14.json`. The module imports only `effect` and earlier protocol modules,
 * so no change elsewhere can alter it. Define the next protocol instead of editing this file.
 */
import { Schema } from "effect";
import { AccountId, JsonObject, WorkflowReplay, WorkflowRunId } from "./1.ts";
import { Placements } from "./12.ts";
import {
  DeclaredRequirements as PreviousRequirements,
  HostRequest,
  InvocationDeadline,
  TrustedToolApproval,
  protocol13,
} from "./13.ts";
import { OAuth2Config } from "./oauth-14.ts";

export * from "./13.ts";

export const CredentialHost = Schema.Union([
  Schema.String.check(
    Schema.isPattern(
      /^(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[0-9]{1,5})?$/,
    ),
  ),
  Schema.String.check(
    Schema.isPattern(
      /^(\*\.)?[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*(?::[0-9]{1,5})?$/,
    ),
  ),
]);

const exposure = {
  plain: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  raw: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  request: Schema.optionalKey(Placements),
};

const clientGuide = { clientGuide: Schema.optionalKey(Schema.String) };

export const DeclaredAuthMethod = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("secrets"),
    label: Schema.String,
    guide: Schema.optionalKey(Schema.String),
    fields: JsonObject,
    ...exposure,
  }),
  Schema.Struct({
    type: Schema.Literal("oauth2"),
    ...OAuth2Config.members[0].fields,
    ...clientGuide,
    response: JsonObject,
    ...exposure,
  }),
  Schema.Struct({
    type: Schema.Literal("oauth2"),
    ...OAuth2Config.members[1].fields,
    ...clientGuide,
    response: JsonObject,
    ...exposure,
  }),
  Schema.Struct({
    type: Schema.Literal("oauth2"),
    ...OAuth2Config.members[2].fields,
    ...clientGuide,
    response: JsonObject,
    ...exposure,
  }),
  Schema.Struct({
    type: Schema.Literal("oauth2"),
    ...OAuth2Config.members[3].fields,
    ...clientGuide,
    response: JsonObject,
    ...exposure,
  }),
]);
export type DeclaredAuthMethod = typeof DeclaredAuthMethod.Type;

export const DeclaredProvider = Schema.Struct({
  name: Schema.NonEmptyString,
  auth: Schema.Record(Schema.NonEmptyString, DeclaredAuthMethod),
  hosts: Schema.optionalKey(Schema.Array(CredentialHost)),
});
export type DeclaredProvider = typeof DeclaredProvider.Type;

export const DeclaredAccountSlot = Schema.Struct({
  definition: DeclaredProvider,
  cardinality: Schema.Literals(["one", "many"]),
  health: Schema.optionalKey(Schema.Literal(true)),
});
export type DeclaredAccountSlot = typeof DeclaredAccountSlot.Type;

export const DeclaredAccountSlots = Schema.Record(Schema.NonEmptyString, DeclaredAccountSlot);
export type DeclaredAccountSlots = typeof DeclaredAccountSlots.Type;

export const DeclaredRequirements = Schema.Struct({
  capabilities: PreviousRequirements.fields.capabilities,
  database: PreviousRequirements.fields.database,
  accounts: Schema.Struct({ app: DeclaredAccountSlots, user: DeclaredAccountSlots }),
  sql: PreviousRequirements.fields.sql,
  events: PreviousRequirements.fields.events,
  icons: PreviousRequirements.fields.icons,
});
export type DeclaredRequirements = typeof DeclaredRequirements.Type;

export const ResolvedAccount = Schema.Struct({
  id: AccountId,
  provider: DeclaredProvider,
  method: Schema.NonEmptyString,
  generation: Schema.optionalKey(Schema.Int),
  fields: JsonObject,
});
export type ResolvedAccount = typeof ResolvedAccount.Type;

export const ResolvedAccountSlots = Schema.Record(
  Schema.NonEmptyString,
  Schema.Union([ResolvedAccount, Schema.Array(ResolvedAccount)]),
);
export type ResolvedAccountSlots = typeof ResolvedAccountSlots.Type;

export const ResolvedAccounts = Schema.Struct({
  app: ResolvedAccountSlots,
  user: Schema.optionalKey(ResolvedAccountSlots),
});
export type ResolvedAccounts = typeof ResolvedAccounts.Type;

export const HostInvocation = Schema.Struct({
  command: HostRequest,
  accounts: ResolvedAccounts,
  approval: Schema.optionalKey(TrustedToolApproval),
  replay: Schema.optionalKey(WorkflowReplay),
  deadline: Schema.optionalKey(InvocationDeadline),
  workflowRun: Schema.optionalKey(WorkflowRunId),
});
export type HostInvocation = typeof HostInvocation.Type;

/** Every message of protocol 14, in the order its snapshot records them. */
export const protocol14 = {
  version: 14,
  schemas: {
    invocation: HostInvocation,
    request: protocol13.schemas.request,
    response: protocol13.schemas.response,
    requirements: DeclaredRequirements,
    catalog: protocol13.schemas.catalog,
    catalogSummary: protocol13.schemas.catalogSummary,
    sharedCatalog: protocol13.schemas.sharedCatalog,
    skills: protocol13.schemas.skills,
    elicitationRequest: protocol13.schemas.elicitationRequest,
    elicitationReply: protocol13.schemas.elicitationReply,
    workflowStep: protocol13.schemas.workflowStep,
    workflowStepReply: protocol13.schemas.workflowStepReply,
    workflowControl: protocol13.schemas.workflowControl,
    cacheCommand: protocol13.schemas.cacheCommand,
    cacheReply: protocol13.schemas.cacheReply,
    accountCheck: protocol13.schemas.accountCheck,
    accounts: ResolvedAccounts,
    migrate: protocol13.schemas.migrate,
  },
} as const;
