import {
  isNewFormatFailure,
  newFormatFailure,
  RequestInvalid,
  StorageError,
} from "@executor-js/sdk/core";
import {
  ToolCallFilters,
  ToolCallId,
  ToolCallPage,
  ToolCallQuery,
  ToolCallRange,
  type ToolCallCaller,
} from "@executor-js/sdk/tool-call-log";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import { Context, Effect, Schema, SchemaAST } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import { AuthenticationUnavailable } from "./auth.ts";
import { RequiredAction } from "./authorization.ts";
import {
  OrganizationForbidden,
  OrganizationReference,
  RequireOrganization,
} from "./organization.ts";

export {
  ToolCall,
  ToolCallFilters,
  ToolCallId,
  ToolCallPage,
  ToolCallPerson,
  ToolCallQuery,
  ToolCallRange,
  ToolCallSource,
  ToolCallStatus,
  toolCallCountLimit,
  toolCallFilterChoices,
  toolCallPage,
  type ToolCallCaller,
} from "@executor-js/sdk/tool-call-log";

export const CurrentToolCallCaller = Context.Reference<ToolCallCaller | undefined>(
  "hosted/CurrentToolCallCaller",
  { defaultValue: () => undefined },
);

export type ReferencedError<S extends Schema.Top> = Schema.Codec<
  S["Type"] & { readonly reference?: ToolCallId },
  S["Encoded"] & { readonly reference?: string },
  S["DecodingServices"],
  S["EncodingServices"]
>;
interface DeclaredErrorClass {
  readonly identifier: string;
  readonly ast: SchemaAST.AST;
  readonly fields: Schema.Struct.Fields;
  readonly extend: (
    identifier: string,
  ) => (
    fields: Schema.Struct.Fields,
    annotations: { readonly httpApiStatus?: number; readonly description?: string },
  ) => unknown;
}
interface ReferencedClass {
  readonly make: (input: object, options: Schema.MakeOptions) => unknown;
}

export const referencedErrors = <
  const Errors extends ReadonlyArray<Schema.Top & DeclaredErrorClass>,
>(
  errors: Errors,
) => {
  const built = new Map<Schema.Top, ReferencedClass & Schema.Top>();
  const pairs = errors.map((error) => {
    const known = built.get(error);
    if (known !== undefined) return { error, referenced: known };
    const status = SchemaAST.resolveAt<number>("httpApiStatus")(error.ast);
    const description = SchemaAST.resolveAt<string>("description")(error.ast);
    const documented = SchemaAST.resolveAt<string>("description")(Schema.toEncoded(error).ast);
    const extended = error.extend(`${error.identifier}WithReference`)(
      { reference: Schema.optionalKey(ToolCallId) },
      {
        ...(status === undefined ? {} : { httpApiStatus: status }),
        ...(description === undefined ? {} : { description }),
      },
    );
    if (!Schema.isSchema(extended)) throw new Error(`${error.identifier} cannot add a reference`);
    const annotated =
      documented === undefined
        ? extended
        : extended.pipe(Schema.annotateEncoded({ description: documented }));
    const referenced = annotated as unknown as ReferencedClass & Schema.Top;
    built.set(error, referenced);
    return { error, referenced };
  });
  const withReference = <E>(error: E, reference: ToolCallId | undefined): E => {
    const pair = pairs.find((candidate) => Schema.is(candidate.error)(error));
    if (pair === undefined || typeof error !== "object" || error === null) return error;
    const kept = Schema.is(pair.referenced)(error) && reference === undefined;
    if (kept) return error;
    const fields = Object.fromEntries(
      Object.keys(pair.error.fields).flatMap((field) =>
        Object.hasOwn(error, field) ? [[field, Reflect.get(error, field)]] : [],
      ),
    );
    const referenced = pair.referenced.make(
      { ...fields, ...(reference === undefined ? {} : { reference }) },
      { disableChecks: true },
    ) as E;
    return isNewFormatFailure(error) ? newFormatFailure(referenced) : referenced;
  };
  return {
    errors: pairs.map(({ referenced }) => referenced) as unknown as {
      readonly [Key in keyof Errors]: ReferencedError<Errors[Key]>;
    },
    withReference,
    referenced: <A, E, R>(handler: Effect.Effect<A, E, R>) =>
      Effect.mapError(handler, (error) => withReference(error, undefined)),
  };
};

export const toolCallWalk = {
  wholeMs: 1_500,
  statementMs: 5_000,
  budgetMs: 3_000,
  stepMs: 1_000,
  stepLimitMs: 1_500,
  firstCalls: 2_000,
  fewestCalls: 50,
  mostCalls: 100_000,
  reason:
    "How a list of tool calls is read when the whole range takes longer than wholeMs: newest first, a step of calls at a time, checking every one of them. The first step is firstCalls long and later ones grow, up to mostCalls, to take about stepMs each. A step that passes stepLimitMs is tried again from the same place with an eighth of the calls, down to fewestCalls. Once budgetMs has passed, the list says how far back it looked and how to go on, instead of failing at the statementMs limit or looking complete when it is not.",
} as const;

export const toolCallSteps = {
  ...toolCallWalk,
  stepMs: 100,
  firstCalls: 250,
  mostCalls: 50_000,
  wholeCost: 1_000,
  countMs: 1_000,
  pauseMs: 20,
  reason:
    "How a list of tool calls is read where one database thread serves every request and no statement can be stopped (PGlite). Other requests wait for the statement that is running, so a step aims at stepMs and starts small enough for a disk that has nothing cached. The whole range is read at once only when Postgres expects it to cost no more than wholeCost, about a thousand pages read in order. Counting stops after countMs. A request runs several statements, so after each step the log waits pauseMs for them.",
} as const;

export const toolCallTurns = {
  atOnce: 3,
  waitMs: 45_000,
  retryMs: 500,
  reason:
    "How many reads of the tool call log one organization runs at once. Each keeps a database connection for up to several seconds, and every organization shares those. A read that finds all atOnce turns taken tries again about every retryMs, and fails as busy after waitMs, before clients that allow a request a minute give up.",
} as const;

export const ToolCallLogBusy = UserFacingError.define({
  tag: "ToolCallLogBusy",
  status: 503,
  title: "Tool calls took too long to read",
  description: "Executor stopped reading the tool call log because it took too long.",
  recovery: {
    action: "Try again, or narrow the time range, filters or search.",
    instructions:
      "Read the tool call log again with a shorter range, a filter such as the app or member, or a more specific search. Do not retry in a loop.",
  },
  retryable: true,
});
export type ToolCallLogBusy = typeof ToolCallLogBusy.Type;

const path = "/api/organizations/:organization/tool-calls";
const organization = { organization: OrganizationReference };
const errors = [
  AuthenticationUnavailable,
  OrganizationForbidden,
  StorageError,
  ToolCallLogBusy,
] as const;
export const HostedToolCalls = HttpApiGroup.make("toolCalls")
  .add(
    HttpApiEndpoint.get("list", path, {
      params: organization,
      query: ToolCallQuery,
      success: ToolCallPage,
      error: [...errors, RequestInvalid],
    })
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "List the organization's logged tool calls, newest first. Owners and admins see every call; members see only their own. A search that is exactly a call reference returns that call alone. When searchedTo is present, the read stopped there to stay quick: every matching call from then until now is in this and earlier pages, and older ones may match too. Pass next as cursor to keep looking, even after a page with few or no items; the list is complete only once next is absent. Each call has its start time (startedAt), running time (durationMs), status, app, tool and the agent or key that made it (source).",
      ),
  )
  .add(
    HttpApiEndpoint.get("filters", `${path}/filters`, {
      params: organization,
      query: Schema.Struct({ range: Schema.optional(ToolCallRange) }),
      success: ToolCallFilters,
      error: errors,
    })
      .annotate(RequiredAction, "read")
      .annotate(
        OpenApi.Description,
        "The members, apps, agents and connections with logged calls in the range that the caller may see: every member's for owners and admins, only their own for members.",
      ),
  )
  .middleware(RequireOrganization);
