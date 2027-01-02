import { providerReason } from "./provider-reason.ts";
import { withLegacyKeys } from "@executor-js/utils/legacy-keys";
import {
  ApiErrorResponse,
  type CallerSession,
  FailureCode,
  FailureFields,
  FailureMessage,
  FailureName,
  FailurePhase,
  FailureSource,
  McpError,
  networkRefusalStatus,
  ProviderError,
  SkillLoadFailed,
  UpstreamError,
} from "apps/contracts";
import { ApiError } from "@executor-js/utils/api-error";
import { type ErrorPresentation, UserFacingError } from "@executor-js/utils/user-facing-error";
import { isNewFormatFailure, newFormatFailure } from "./new-format-failure.ts";
import { callPresentation, type CausePresentation, MayHaveWritten } from "./call-presentation.ts";
/** Tool discovery and calls, using the accounts each operation names. */
import {
  Context,
  type Effect,
  type Fiber,
  Match,
  Option,
  type Result,
  Schema,
  type Scope,
} from "effect";
import {
  ApprovalElicitation,
  ApprovalResponse,
  ElicitationFailed,
  HostAccountsInvalid,
  HostDeclarationInvalid,
  HostEvaluationFailed,
  HostRequestInvalid,
  HostedRouter,
  type HostRouterError,
  HostedTool,
  HostedToolSummary,
  type ElicitationHandler,
} from "apps/contracts";
import { SkillFileProblem, skillFileProblemText } from "./skill-source.ts";
import { StorageError, CredentialsError, RequestInvalid } from "./shared.ts";
import { hostApiChangingCode } from "./host-api.ts";
import { statedYouTubeShare } from "./youtube-share.ts";
import {
  RuntimeBuildUnavailable,
  RuntimeFailure,
  runtimeFailures,
  RuntimeProtocolFailed,
  RuntimeProtocolUnsupported,
} from "./runtime.ts";
import type { CatalogReadOptions } from "./declarations.ts";
import type { Executor } from "./executor.ts";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  AccountId,
  AppId,
  ApprovalRequestId,
  Cursor,
  VersionId,
  Json,
  OwnerId,
  ProviderId,
  PageLimit,
  ToolName,
} from "./shared.ts";
import { AccountNotFound } from "./account.ts";
import {
  AccountRequired,
  AccountChoiceUnsupported,
  AccountSelectionInvalid,
  AppAccounts,
  AppAccountsQuery,
  AppNotFound,
  AppNotDeployed,
} from "./apps.ts";
import { VersionNotFound } from "./version.ts";
import { OAuthReconnectRequired, OAuthRenewalFailed } from "./oauth.ts";

/** Retention bound for a pending SDK approval and its consumed marker. */
export const ToolApprovalLimits = Schema.Struct({
  ttlMs: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type ToolApprovalLimits = typeof ToolApprovalLimits.Type;
/** Current consume-once approval lifetime; this does not extend a live tool invocation. */
export const defaultToolApprovalLimits = ToolApprovalLimits.make({ ttlMs: 15 * 60 * 1000 });

/**
 * Names where a host issued a call, such as one person's run from its dashboard. A pending approval
 * saves it, and only a resume that presents the same issuer can consume the request, so each
 * approval is answered only through the flow that issued it. Opaque to the SDK.
 */
export const ToolApprovalIssuer = Schema.NonEmptyString.pipe(Schema.brand("ToolApprovalIssuer"));
export type ToolApprovalIssuer = typeof ToolApprovalIssuer.Type;
/**
 * Per-invocation host context. These are not HTTP payloads, so a remote caller cannot present an
 * issuer. Only `issuer` enters approval storage.
 */
export interface ToolInvocationOptions {
  readonly elicitation?: ElicitationHandler;
  readonly issuer?: ToolApprovalIssuer;
  /**
   * The client session the call comes from, as an opaque name the host derives: one MCP client
   * session of one caller, say. The app keeps state it holds for a caller between calls, such as
   * an upstream MCP session, only under it; a call without it keeps none.
   */
  readonly callerSession?: typeof CallerSession.Type;
}
/** The room of one read of a listing, for a caller that sends the page. */
export interface ListingUse {
  readonly scope: Scope.Closeable;
  /** Set by the read. */
  page: ((bytes: number) => Effect.Effect<PageRoom>) | undefined;
  /** Give the listing's room back and keep `bytes` for what is left to send. */
  readonly written: (bytes: number) => Effect.Effect<PageRoom>;
}
export interface PageRoom {
  /** The client took more. A page nobody takes from does not keep its room. */
  readonly taken: Effect.Effect<void>;
  /** What is left to send now needs only `bytes`. */
  readonly shrunk: (bytes: number) => Effect.Effect<void>;
  readonly sent: Effect.Effect<void>;
}
/** How an in-process caller with its own wait bound reads a tool listing. Not an HTTP input. */
export interface ToolListOptions extends CatalogReadOptions {
  /**
   * Report a listing that another request started at least this long ago, and that is still
   * running, as `ToolListingTimedOut` at once instead of waiting for it. A caller that gives up
   * after this long, such as MCP discovery, would not get it in time. Such a caller is also told
   * at once about a remembered failure. Without it the read waits for a live evaluation.
   */
  readonly reportRunningAfterMillis?: number;
  /**
   * End a page of `tools.list` at its limit alone, not before the tool that would take its JSON
   * past `toolPageChars`. For a caller that keeps every page in this process, such as MCP
   * discovery: its tools share their definitions, so a large listing costs no more held whole,
   * and one page reads it once. A caller that sends pages on, such as an HTTP route, omits it.
   */
  readonly unboundedPages?: true;
  /**
   * The apps one search reads together, this read's app among them. A host may read their state
   * in shared statements, but never with an app outside the batch: a search waits only on the apps
   * it reaches, so one app's slow or locked rows hold up no search that does not reach it. Without
   * it the read takes its own state alone.
   */
  readonly searchBatch?: ReadonlyArray<AppId>;
  /**
   * Keeps the room this read takes; see `ListingRoomPolicy`. A caller that writes the page into an
   * answer calls `written` once it no longer needs the page, or closes `scope`.
   */
  readonly room?: ListingUse;
}
export {
  ElicitationFailed,
  type ElicitationHandler,
  type FormElicitation,
  type ElicitationResponse,
} from "apps/contracts";

/**
 * Host-only: the accounts the host resolved for the tool call it is about to make, from the
 * caller's linked accounts and choices, and the app's owner it checked them under. With it,
 * `tools.call` reads the app and those accounts and runs the actor's app recheck in one round
 * trip instead of one after another. Nothing here is trusted. The call still makes every read,
 * after the host's check, uses it only when the call names the same app and accounts, and uses a
 * read made with these values only when its own app read agrees with them; otherwise it reads and
 * checks again in order. Never supplied by authored code.
 */
export const InvocationSelection = Context.Reference<
  | {
      readonly app: AppId;
      readonly owner: OwnerId;
      readonly accounts: AppAccounts;
    }
  | undefined
>("executor/InvocationSelection", { defaultValue: () => undefined });
/**
 * Host-only: told the kind of the tool a call runs: the caller's, or for a call that named none,
 * the one the app's catalog gives the tool. `known` gets it once it is known. `looking` gets the
 * lookup of a call that does not wait for it; the lookup can outlast the call, and whoever is told
 * must wait for it or interrupt it. A call that fails before then reports none. Never supplied by
 * authored code.
 */
export const ToolCallKindObserved = Context.Reference<
  | {
      readonly known: (kind: ToolKind) => void;
      readonly looking: (lookup: Fiber.Fiber<ToolKind | undefined>) => void;
    }
  | undefined
>("executor/ToolCallKindObserved", { defaultValue: () => undefined });
/**
 * Host-only: when true, an approval-required invocation resolves and records the tool's catalog
 * kind even if the caller omitted `kind` on a fast path that skipped listing tools.
 */
export const RecordApprovalKind = Context.Reference<boolean>("executor/RecordApprovalKind", {
  defaultValue: () => false,
});
/**
 * Host-only: told the answer of a deploy tool that succeeded in the Executor app's version that the
 * product supplied (see `suppliedVersion` in ResourceLifecycle), before the call answers.
 */
export const SuppliedDeployAnswered = Context.Reference<((answer: Json) => void) | undefined>(
  "executor/SuppliedDeployAnswered",
  { defaultValue: () => undefined },
);
/**
 * Host-only: the reads `tools.call` would make for a selection, made by the host beside its own
 * checks in one batch (see {@link PrefetchHost}). `value` is opaque to the host. `tools.call` uses
 * it only for the app, owner and accounts of its {@link InvocationSelection}, and only once: a
 * later call in its scope reads live, as grant rows read ahead are consumed on first use. Every
 * read it holds is checked as the call's own reads are. Never supplied by authored code.
 */
export const InvocationPrefetch = Context.Reference<
  | {
      readonly app: AppId;
      readonly owner: OwnerId;
      readonly accounts: AppAccounts;
      readonly value: unknown;
    }
  | undefined
>("executor/InvocationPrefetch", { defaultValue: () => undefined });
/**
 * Host-only: the reads `tools.searchable` would make for many targets of one owner, made ahead in
 * a fixed number of statements ({@link PrefetchHost}'s `searchable`). `value` is opaque to the
 * host. `tools.searchable` uses an entry only for the app, version and accounts it was made for,
 * under the same actor, and only once; any other read, and a read made ahead that failed in
 * storage, reads live. Never supplied by authored code.
 */
export const SearchablePrefetch = Context.Reference<SearchablePrefetched | undefined>(
  "executor/SearchablePrefetch",
  { defaultValue: () => undefined },
);
/** What {@link PrefetchHost}'s `searchable` read, for {@link SearchablePrefetch}. */
export interface SearchablePrefetched {
  readonly owner: OwnerId;
  readonly value: unknown;
}
/**
 * Host-only: the reads `skills.bundle` would make for many targets of one owner, made ahead
 * ({@link PrefetchHost}'s `skills`). `value` is opaque to the host. `skills.bundle` uses an entry
 * only for the app, version and accounts it was made for, under the same actor; any other read is
 * live. Never supplied by authored code.
 */
export const SkillsPrefetch = Context.Reference<SkillsPrefetched | undefined>(
  "executor/SkillsPrefetch",
  { defaultValue: () => undefined },
);
/**
 * What {@link PrefetchHost}'s `skills` read, for {@link SkillsPrefetch}. `refused` collects the apps
 * whose bundle failed because a check made with the read no longer passed.
 */
export interface SkillsPrefetched {
  readonly owner: OwnerId;
  readonly refused: ReadonlySet<AppId>;
  readonly value: unknown;
}
/** Host-only reads made ahead for a tool call, outside the public HTTP/Promise facade. */
export const PrefetchHost = Symbol("executor.PrefetchHost");
export interface PrefetchHost {
  /**
   * The reads `tools.searchable` makes for each target, after the host's own checks resolved its
   * version and accounts: the apps and accounts, each target's kept search rows, the actor's app
   * rechecks and the account grants, each kind in one statement for every target together. It
   * never fails: a target whose reads did not answer is read live by `tools.searchable`.
   */
  readonly searchable: (input: {
    readonly owner: OwnerId;
    readonly targets: ReadonlyArray<{
      readonly app: AppId;
      readonly version: VersionId;
      readonly accounts: AppAccounts;
    }>;
  }) => Effect.Effect<SearchablePrefetched>;
  /**
   * The apps, versions and accounts `skills.bundle` reads for each target, after the host's own
   * checks resolved its version and accounts, in two statements for every target together. A target
   * whose app was not found fails its bundle with `AppNotFound`.
   *
   * A bundle served from them passes the actor's app recheck and the account grants after its
   * skills load, whether they were kept or the app's code just ran. Beside that recheck, and once
   * more before an app's code runs, `allowed` says which of the asked apps the host still lets this
   * caller load with the same accounts. `running` names those whose code is to run. An app whose
   * account got new credentials since they were read does not run.
   *
   * Bundles that wait for a check together share its statements, and each passes or fails on its
   * own. A shared check is tried once for each of `triesMillis`, the time it may take. When none
   * succeeds, it and all later ones are made for one bundle at a time.
   */
  readonly skills: (input: {
    readonly owner: OwnerId;
    readonly targets: ReadonlyArray<{
      readonly app: AppId;
      readonly version: VersionId;
      readonly accounts: AppAccounts;
    }>;
    readonly allowed: (
      apps: ReadonlyArray<AppId>,
      running: ReadonlyArray<AppId>,
    ) => Effect.Effect<ReadonlySet<AppId>, StorageError>;
    readonly triesMillis: ReadonlyArray<number>;
  }) => Effect.Effect<SkillsPrefetched, StorageError>;
  /**
   * The reads `apps.get` and then `tools.call` make for one app, as effects of one statement each
   * that never fail, for the host to send in one batch beside its own checks. Without `known`,
   * only the app is read. With it, the accounts `known.accounts` names are read too, with the
   * `CurrentActor`'s app recheck for them and the grants of the accounts `known.hint` says hold
   * one (those whose requirement may sign in with something other than secrets without a hint):
   * `known` is the accounts and hint the host's previous call for this app resolved, and names
   * rows to read, nothing more. Once the leaves have run, `take` returns what they read, as values
   * for one call; it may run once for each of several calls. Selections with the same `key` read
   * the same rows for one `CurrentActor`.
   */
  readonly invocation: (selection: {
    readonly app: AppId;
    readonly owner: OwnerId;
    readonly known?: { readonly accounts: AppAccounts; readonly hint: unknown } | undefined;
  }) => {
    readonly key: string;
    readonly leaves: ReadonlyArray<Effect.Effect<void>>;
    readonly take: Effect.Effect<PrefetchedInvocation>;
  };
}
/** What {@link PrefetchHost} read for one app. */
export interface PrefetchedInvocation {
  /** What `apps.get({ app, owner })` would have returned; undefined when it was not read. */
  readonly app:
    | Result.Result<
        Effect.Success<ReturnType<Executor["apps"]["get"]>>,
        Effect.Error<ReturnType<Executor["apps"]["get"]>>
      >
    | undefined;
  /**
   * For {@link InvocationPrefetch}: the reads made with `known`, when every one answered; a read
   * that failed in storage makes the call read again on its own.
   */
  readonly invocation:
    | {
        readonly app: AppId;
        readonly owner: OwnerId;
        readonly accounts: AppAccounts;
        readonly value: unknown;
      }
    | undefined;
  /**
   * Keep beside the accounts the next call resolves, as its `known.hint`; opaque to the host.
   * Made from the app read alone when `known` was not given, so it already says which of the
   * app's requirements may hold grants.
   */
  readonly hint: unknown;
  /** Whether any read failed in storage; the host then reads nothing from this batch. */
  readonly failed: boolean;
}

/**
 * Copy for a refusal the app's reply reports, which has no presentation of its own. `message` is
 * what a caller whose call did not write is told. `description` states what happened without
 * advising another call or claiming what ran; `recovery` is that caller's advice.
 */
interface RefusalCopy {
  readonly message: string;
  readonly title: string;
  readonly description: string;
  readonly recovery: ErrorPresentation["recovery"];
}

/** A refusal's presentation, through `callPresentation`. */
const refusalPresentation =
  <Fields>(copy: (fields: Fields) => RefusalCopy) =>
  (fields: Fields & { readonly mayHaveWritten?: true | undefined }): ErrorPresentation => {
    const { title, description, recovery } = copy(fields);
    return callPresentation(() => ({ title, description, recovery, retryable: false }))(fields);
  };

/**
 * A refusal's message. A call that may have written leads with Executor's instruction not to
 * repeat it, then states what happened; it has no recovery field, so the message carries both.
 */
const refusalMessage =
  <Fields>(copy: (fields: Fields) => RefusalCopy) =>
  (fields: Fields & { readonly mayHaveWritten?: true | undefined }): string => {
    const presented =
      fields.mayHaveWritten === true ? refusalPresentation(copy)(fields) : undefined;
    return presented === undefined
      ? copy(fields).message
      : isNewFormatFailure(fields)
        ? presented.description
        : `${presented.recovery.action} ${presented.description}`;
  };

/**
 * The same failure, recording that its operation may change data and may have begun. It is
 * encoded and decoded again with `mayHaveWritten`, so the class presents it as its own.
 */
export const mayHaveWritten = <A extends { readonly mayHaveWritten?: true | undefined }, I>(
  schema: Schema.Codec<A, I>,
  failure: A,
): A => {
  const { notSent: _, ...encoded } = Schema.encodeSync(schema)(failure) as I & {
    readonly notSent?: unknown;
  };
  return Schema.decodeUnknownSync(schema)({ ...encoded, mayHaveWritten: true });
};

/** Why a running tool could not complete its user interaction. */
const elicitationFailures = {
  unavailable: "The tool requested input, but input delivery was unavailable for this invocation.",
  transaction: "The tool asked for input inside a database transaction, which is not allowed.",
  "invalid-request": "The tool's input request was invalid.",
  "invalid-response": "The input response did not match the tool's request.",
  transport: "The tool’s input request or answer could not be delivered.",
  expired: "The tool’s input request expired before Executor received an answer.",
  forbidden: "This caller may no longer answer the tool's input request.",
} as const;
/**
 * What to do about each failed input request, and whether repeating the call unchanged can help.
 * Repeat advice is for a read: a call that may have written is presented without it.
 */
const elicitationRecovery = {
  unavailable: {
    action: "Use a supported input-delivery path.",
    instructions:
      "Check whether the client supports input requests or the invocation ended. Use a supported input-delivery path, or tell the user the tool needs their input.",
    retryable: false,
  },
  transaction: {
    action: "Change the app so the tool asks for input outside its database transaction.",
    instructions:
      "The tool requested input while its database transaction was open. Collect any input needed for the write before opening the transaction.",
    retryable: false,
  },
  "invalid-request": {
    action: "Check the tool’s input request before changing the app.",
    instructions:
      "Executor could not accept or record the tool’s input request. Check its form and delivery limits before changing the app.",
    retryable: false,
  },
  "invalid-response": {
    action: "Correct the input response before another attempt.",
    instructions:
      "The input response did not match the requested form or response format. Correct it before another attempt. If the execution is still paused, answer through resume.",
    retryable: true,
  },
  transport: {
    action: "Try again once. If it fails again, tell the user the tool’s input request fails.",
    instructions:
      "For a read, one further attempt may help. If it fails again, tell the user the tool’s input request fails.",
    retryable: true,
  },
  expired: {
    action: "Call the tool again when the user can answer its input request.",
    instructions:
      "Retry a read when the user can answer. Check delivery if an answer was already sent.",
    retryable: true,
  },
  forbidden: {
    action: "Confirm or restore access to the app and its accounts before another attempt.",
    instructions:
      "Executor checks the caller's access before it delivers an input request, and that check was refused, such as after access changed while the tool was waiting. Confirm or restore the caller's access to the app and its accounts before another attempt.",
    retryable: false,
  },
} as const;
/** A running tool could not complete its user interaction. Earlier effects may have completed. */
export const ToolElicitationFailed = UserFacingError.define({
  tag: "ToolElicitationFailed",
  status: 422,
  fields: {
    app: AppId,
    version: VersionId,
    tool: ToolName,
    reason: ElicitationFailed.fields.reason,
    mayHaveWritten: MayHaveWritten,
  },
  recorded: ({ reason }) => elicitationFailures[reason],
  presentation: callPresentation(({ reason }) => {
    const { action, instructions, retryable } = elicitationRecovery[reason];
    return {
      title: "The tool needed more input",
      description: elicitationFailures[reason],
      recovery: { action, instructions },
      retryable,
    };
  }),
});
export type ToolElicitationFailed = typeof ToolElicitationFailed.Type;

/** One callable in an app's live definition. inputSchema is a JSON Schema document. */
export const ToolFields = Schema.Struct({
  ...HostedTool.fields,
  app: AppId,
  version: VersionId,
  name: ToolName,
});
export const Tool = ToolFields.pipe(withLegacyKeys({ version: "deployment" }));

export type Tool = typeof Tool.Type;

/**
 * A group of tools in an app's live catalog. `path` is "" for the app's root. Its instructions,
 * when present, are the skill named `skill`. A router with `error` could not list its tools.
 */
export const ToolRouter = HostedRouter;
export type ToolRouter = typeof ToolRouter.Type;

/**
 * The most JSON a page of `tools.list` holds, in UTF-16 code units, unless its first tool alone is
 * more; see `ToolListOptions.unboundedPages`. Each tool of a page carries a copy of every
 * definition its schemas reach, which for a densely connected API, such as Stripe's, is about
 * 630,000 characters per tool, so a count alone does not bound a page. Pages of the largest vendor catalogs
 * otherwise end at their count: Cloudflare's first 2,000 tools are about 13 million.
 */
export const toolPageChars = 16 * 1024 * 1024;

/** One page of a live catalog, evaluated with the named accounts. */
const ToolPageFields = Schema.Struct({
  version: VersionId,
  /** The accounts the catalog was evaluated with; calls name the same accounts. */
  accounts: AppAccounts,
  items: Schema.Array(Tool),
  /** Every router in the catalog, on every page. */
  routers: Schema.Array(ToolRouter),
  next: Schema.optional(Cursor),
});
export const ToolPage = ToolPageFields.pipe(withLegacyKeys({ version: "deployment" }));

export type ToolPage = typeof ToolPage.Type;

/** One callable's name and description. Its schemas are read with tools.get. */
export const ToolSummaryFields = Schema.Struct({
  ...HostedToolSummary.fields,
  app: AppId,
  version: VersionId,
  name: ToolName,
});
export const ToolSummary = ToolSummaryFields.pipe(withLegacyKeys({ version: "deployment" }));

export type ToolSummary = typeof ToolSummary.Type;

/** The whole live catalog without schemas, evaluated with the named accounts. */
const ToolIndexFields = Schema.Struct({
  version: VersionId,
  accounts: AppAccounts,
  items: Schema.Array(ToolSummary),
  routers: Schema.Array(ToolRouter),
});
export const ToolIndex = ToolIndexFields.pipe(withLegacyKeys({ version: "deployment" }));

export type ToolIndex = typeof ToolIndex.Type;

/**
 * A listing kept as search rows: its declaration key, so a new version, account selection or
 * credential generation is another one.
 */
export const ToolSearchListing = Schema.String.pipe(Schema.brand("ToolSearchListing"));
export type ToolSearchListing = typeof ToolSearchListing.Type;

/** One app target's current listing, kept as search rows. */
export interface SearchableTools {
  readonly listing: ToolSearchListing;
  readonly version: VersionId;
  /** The accounts the listing was read with; a search target of this listing names them. */
  readonly accounts: AppAccounts;
  /**
   * The target the listing was indexed under, when it was indexed with one given rather than one
   * named by `accounts`, as a list read per caller is.
   */
  readonly target?: string | undefined;
  /** The listing's routers that could not list their tools. */
  readonly routers: ReadonlyArray<ToolRouter>;
  /**
   * The rows are an earlier listing's, evaluated at `listedAt`, kept because renewing them failed
   * in the app or its upstream with `failure`.
   */
  readonly stale?: {
    readonly listedAt: number;
    readonly failure: AppEvaluationFailed | AppProviderFailed;
  };
  readonly unlinkedAccounts?: {
    readonly names: ReadonlyArray<string>;
    readonly url: string;
  };
  /** The caller's tool list had `listed` tools, and the listing holds only the first `held`. */
  readonly partialList?: {
    readonly listed: number;
    readonly held: number;
  };
  readonly unavailableParts?: ReadonlyArray<{
    readonly prefix: string | null;
    readonly kind: string;
    readonly message: string;
  }>;
}

/**
 * Tools of a search target: the read-only ones when `readOnly` is set, and the tools `names`
 * lists. A target's tools must be in every scope it carries; a target with none has every tool.
 */
export interface ToolSearchScope {
  readonly readOnly: boolean;
  readonly names: ReadonlyArray<ToolName>;
}

/** A searchable listing of one app target, in the order its tools rank on ties. */
export interface ToolSearchTarget {
  readonly listing: ToolSearchListing;
  readonly app: AppId;
  /**
   * The accounts `searchable` returned with the listing. A listing read with other accounts is not
   * this target's and finds nothing.
   */
  readonly accounts: AppAccounts;
  /** The target the listing was indexed under, when `searchable` returned one; `accounts` is then not read. */
  readonly target?: string | undefined;
  /** Words every tool of the target also matches, such as its app's name. */
  readonly labels: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<ToolSearchScope>;
  /** Only tools named this or below it, such as the tools of one router. */
  readonly below?: string | undefined;
}

export interface ToolSearchInput {
  readonly targets: ReadonlyArray<ToolSearchTarget>;
  /** Words to rank tools by. A query without words lists every tool in target and name order. */
  readonly query: string;
  readonly offset: number;
  readonly limit: number;
  /**
   * List every target's own first tools in name order instead of ranking all targets together;
   * `query`, `offset` and `limit` are then not read. The tools are outlines: a name and whether it
   * is read-only, with an empty description. The first `described` of each target also keep their
   * input schema's property names and required list, with `true` for each property's schema. A tool
   * that takes `{ accountId, input }` keeps those of its first account's `input`, under `anyOf`.
   * `appDescription` also asks for the description of each target's app, at most that many characters.
   */
  readonly outline?:
    | {
        readonly tools: number;
        readonly described: number;
        readonly appDescription?: number | undefined;
      }
    | undefined;
  /**
   * Answer only which targets list any tool, in `lists`; no tool is read or named. A caller limited
   * to some of an app's tools is answered for all of them.
   */
  readonly presence?: true | undefined;
  /**
   * Answer only which targets' tool takes `{ accountId, input }`, in `lists`, with one small read; no
   * tool is returned. Each target's scopes name one tool, looked up in the app's newest listings
   * whichever accounts they were read with, so `listing` and `accounts` are not read.
   */
  readonly takesAccount?: true | undefined;
}

/**
 * One ranked tool. Targets are indexes into the input. A tool several of an app's targets list
 * with the same signature is one item, at its first target; `also` lists the others.
 */
export interface ToolSearchItem {
  readonly target: number;
  readonly also: ReadonlyArray<number>;
  readonly tool: Tool;
  /** The router the tool is listed under, if any. */
  readonly router?: ToolRouter | undefined;
}

export interface ToolSearchPage {
  readonly items: ReadonlyArray<ToolSearchItem>;
  /** Ranked items after this page. */
  readonly remaining: number;
  /**
   * Indexes of targets whose listing has no rows any more, such as one superseded for longer
   * than its rows are kept. Their tools are not ranked; callers report them unavailable.
   */
  readonly missing: ReadonlyArray<number>;
  /** For an outline, how many tools each target lists after the ones in `items`, by target index. */
  readonly unlisted?: ReadonlyArray<number> | undefined;
  /**
   * For an outline with `appDescription`, what each target's root router says about the app, by
   * target index. A target that lists no tool under its scopes has none.
   */
  readonly appDescriptions?: ReadonlyArray<string | undefined> | undefined;
  /** For a presence or `takesAccount` search, the indexes of targets it holds for. */
  readonly lists?: ReadonlyArray<number> | undefined;
}

const evaluationInstructions =
  "Reproduce tool discovery for the current app, version, and chosen accounts. Inspect safe runtime diagnostics to distinguish an unavailable build, invalid app definition, invalid account links, protocol failure, or app evaluation failure. This error alone does not identify which cause occurred. Do not assume an account needs reconnecting. Verify that the Tools page loads after the repair.";
/**
 * What to do when the answer the skill loader received points to a repository or ref it cannot
 * find. The answer reached the app's code, which can stand in for a failed request, so it is not
 * claimed to be the service's, and the repository is not claimed missing.
 */
const missingSource = {
  repository: {
    action:
      "Check the repository the app’s skill source names. If it is private, pass a GitHub account and its token to the skill loader.",
    instructions:
      "Reading the repository the skill source names without credentials returned HTTP 404 or 401: it may be misspelled, it may be private, or the request may have failed. This does not show that the repository does not exist. Check the repository name in the skill loader's options for typos. For a private repository, pass the loader a GitHub account and its token, such as account: ctx.app.accounts.github and token: ctx.app.accounts.github.fields.token, from an app requirement whose provider declares hosts github.com and raw.githubusercontent.com; someone who can edit the app links an account for everyone whose token can read the repository. Alternatively, bundle its skill folders with the app.",
  },
  ref: {
    action: "Check the branch or tag the app’s skill source names.",
    instructions:
      "The refs read from the repository include no branch or tag with the name the skill source gives. Check the ref in the skill loader's options against the repository's branches and tags.",
  },
} as const;
/**
 * A service that answers 404 may hide a source the request's credentials cannot read, as GitHub
 * does for a private repository, so the source is not claimed missing.
 */
const unavailableSource = {
  action:
    "Check the address or repository the app’s skill source names, and that any account it reads with can access it.",
  instructions:
    "Reading the source returned HTTP 404. The address or repository name may be misspelled, or the source may exist but not be readable with the credentials sent: GitHub answers 404 when a token cannot read a private repository. This does not show that the source does not exist. Check the name in the skill loader's options for typos, and that the account passed to the loader, if any, is selected and its token can read the source. Do not print the token.",
};
/** A request carrying an account's token was refused for a host its provider does not declare. */
const refusedCredentialHost = {
  action: "Check the hosts the provider of the skill loader’s account declares.",
  instructions:
    "A request of the skill loader that carried the account's token was refused because the account's provider does not declare the host it went to. The provider must declare every host the loader sends the token to: for GitHub, github.com and raw.githubusercontent.com. Reconnect an account connected with the provider's current hosts. Do not print the token.",
};
const invalidSourceInstructions =
  "The skill loader reported a problem with its source, which its message names. Its settings may not be valid, such as a malformed or non-HTTP URL or an invalid repository name or path, or the source may list a file Executor cannot read, such as a symbolic link or a path outside the skill's folder. Check the skill loader's options and the files the source publishes.";
const skillInstructions =
  "The app loads skills from a remote source. Read the app source to find the skill loader and its options. Do not print credentials or raw responses, and do not change accounts. If the factory awaits the loader, tools and skills both fail when that load fails. Declare it with dynamicSkills instead, such as dynamicSkills: dynamicSkills({ list: () => githubSkills(...) }), so only skill reads call it. To stop depending on the remote source, the app can bundle its skill folders and read them with folderSkills. Verify that the Skills and Tools pages load after the repair.";

/**
 * The error an app's own code threw, or the specific app data failure it hit. The message, code
 * and fields are the app's own, bounded and with the invocation's account secrets replaced.
 */
export const AppFailure = Schema.Struct({
  source: FailureSource,
  errorName: FailureName,
  code: Schema.optional(FailureCode),
  message: FailureMessage,
  /** The thrown error's own scalar fields, such as `reason` or `pointer`. */
  fields: Schema.optional(FailureFields),
});
export type AppFailure = typeof AppFailure.Type;

/** The tool's code ran, and its result could not be used. The app's report does not say why. */
export const unusableToolResult = {
  source: "app",
  errorName: "InvalidToolResult",
  message:
    "The tool ran, but it returned nothing (undefined), or a value that is not JSON or does not match its declared output. Its code must return a JSON value, or null when it has no result.",
} as const satisfies AppFailure;

/** The thrown error's fields as `name: value` pairs, each value as JSON. */
const fieldsText = (fields: FailureFields | undefined) =>
  fields === undefined
    ? ""
    : ` Details: ${Object.entries(fields)
        .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
        .join("; ")}.`;

const openapiSourceFailure = ({ source, errorName, code }: AppFailure) =>
  source === "service" && errorName === "OpenapiError" && code === "source_fetch";

const openapiSourceRecovery = {
  action: "Check the app’s OpenAPI document URL.",
  instructions:
    "Check that the source URL serves a public OpenAPI document and redirects at most three times on the same origin.",
};

/** One line naming who raised the failure, its code, its own message and its fields. */
export const appFailureText = (failure: AppFailure) => {
  const { source, errorName, code, message, fields } = failure;
  if (openapiSourceFailure(failure)) return message;
  return source === "storage"
    ? `${errorName === "CacheError" ? "App cache" : "App data"} failed (${code ?? errorName}): ${message}`
    : source === "service"
      ? `The app's API call failed: ${message}`
      : `The app threw ${errorName}${code === undefined ? "" : ` (${code})`}: ${message}${fieldsText(fields)}`;
};

/** Whether the app reported Executor refusing it a host API document of another revision. */
export const refusedHostApi = (failure: AppFailure | undefined) =>
  failure?.source === "app" && failure.code === hostApiChangingCode;

/**
 * The app reported that Executor refused it Executor's own API document because the document is
 * of another revision than the one its tools are kept for, as Executor's network does while a
 * deploy changes the API (`hostApiChangingCode`, on a rejected `fetch` or on the `HttpClientError`
 * `ctx.fetch` wraps it in). The report crosses from the app's isolate, so the copy says the app
 * reported it. It clears when the deploy finishes.
 */
const hostApiChanging = (failure: AppFailure) =>
  refusedHostApi(failure)
    ? {
        title: "Executor’s API is changing",
        description:
          "The app reported that Executor’s API is changing (a deploy is in progress), so it could not load its tools.",
        recovery: {
          action: "Retry shortly.",
          instructions:
            "The app reads Executor's own API. Executor refuses it a version of that API other than the one its tools are kept for, which happens for a few seconds while a deploy changes the API. Retry in a few seconds, at most a few times. If it continues for minutes, report it to whoever operates this Executor.",
        },
        retryable: true,
      }
    : undefined;

/** The error a service stated, with its own message quoted after Executor's explanation. */
const upstreamText = (upstream: UpstreamError | undefined, stated: string) =>
  upstream === undefined
    ? ""
    : ` ${stated} ${upstream.code}${upstream.message === undefined ? "" : `: ${JSON.stringify(upstream.message)}`}.`;

/** The stage of a provider failure, as a clause. */
const phaseText = (phase: FailurePhase | undefined) =>
  phase === undefined
    ? ""
    : phase === "connect"
      ? " while connecting"
      : phase === "call"
        ? " while calling a tool"
        : " while listing its tools";

/** Name the packaged skill file that keeps an app's skills from loading. */
const skillFilePresentation = (skillFile: SkillFileProblem) => ({
  title: "Skills could not be loaded",
  description: `Executor could not load this app’s skills. ${skillFileProblemText(skillFile)}`,
  recovery: {
    action: "Fix this file and deploy the app again.",
    instructions:
      "A packaged skill file that the app cannot read keeps every skill of this version from loading; its tools still work. Correct the file in the app's source and deploy it. A deploy leaves out only the skills that cannot be read and names each one. If the skills still do not load after that, another part of the app's skills is declared wrongly.",
  },
  retryable: false,
});

/** Present a skill load failure with the loader's own message. */
const skillPresentation = ({
  reason,
  message,
  status,
  missing,
}: {
  readonly reason: SkillLoadFailed["reason"];
  readonly message?: string | undefined;
  readonly status?: number | undefined;
  readonly missing?: SkillLoadFailed["missing"];
}) => {
  const retryable =
    reason === "rate_limited" ||
    reason === "changed" ||
    (reason === "request" && (status === undefined || status >= 500));
  const source =
    reason === "request" && status === 404
      ? unavailableSource
      : reason !== "source"
        ? undefined
        : status === networkRefusalStatus
          ? refusedCredentialHost
          : missing === undefined
            ? {
                action: "Check the app’s skill source settings and the files it lists.",
                instructions: invalidSourceInstructions,
              }
            : missingSource[missing];
  const action =
    source?.action ??
    (reason === "rate_limited"
      ? "Wait for the rate limit to reset, then try again."
      : retryable
        ? "Try again. If this continues, check the app’s skill source."
        : "Check the app’s skill source, then try again.");
  return {
    title:
      reason === "rate_limited" ? "Skill source rate limit reached" : "Skills could not be loaded",
    description: message || "The app could not load its skills.",
    recovery: {
      action,
      instructions:
        source === undefined ? skillInstructions : `${source.instructions} ${skillInstructions}`,
    },
    retryable,
  };
};

/**
 * An MCP server's failure: its safe phase, reason and HTTP status, and the JSON-RPC error it
 * answered with, such as a refusal and how to fix it.
 */
export const McpFailure = Schema.Struct({
  phase: McpError.fields.phase,
  reason: McpError.fields.reason,
  status: McpError.fields.status,
  /** The JSON-RPC error the server answered with, bounded and with account secrets replaced. */
  upstream: McpError.fields.upstream,
  /** The refused request carried the session ID the server issued at initialization. */
  session: McpError.fields.session,
});
export type McpFailure = typeof McpFailure.Type;

/** An MCP failure's fields, without keys for absent ones. */
const mcpFailure = ({ phase, reason, status, upstream, session }: McpError): McpFailure => ({
  phase,
  reason,
  ...(status === undefined ? {} : { status }),
  ...(upstream === undefined ? {} : { upstream }),
  ...(session === undefined ? {} : { session }),
});

/**
 * What traces and error reports record for a failure an app or its MCP server stated: who failed,
 * in Executor's words, with the typed reason, phase and status. Never the app's message, error
 * name, code or fields, nor a service's stated error; those reach only the caller. Every value
 * interpolated is a closed literal, except a status: released protocols accept any number for an
 * MCP status, so only an HTTP status is recorded.
 */
const recordedStatus = (status: number | undefined) =>
  status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
    ? ` (HTTP ${status})`
    : "";
const recordedApp = ({ source }: AppFailure) =>
  source === "storage"
    ? "the app's data store failed"
    : source === "service"
      ? "the app's API call failed"
      : "the app's code raised an error";
const recordedMcp = ({ phase, reason, status }: McpFailure) =>
  `the app's MCP server failed during ${phase} (${reason})${recordedStatus(status)}`;

/**
 * Present an MCP server failure from its safe phase, reason, HTTP status and JSON-RPC error. The
 * app reports all of them, so they choose the copy and a read's retry policy, but never claim that
 * a request was not sent or changed nothing. A failed tool call's presentation is for a read; a
 * call that may have written is presented with Executor's instruction first and is never retryable
 * (see `callPresentation`), whatever the reason.
 */
export const mcpFailurePresentation = ({
  phase,
  reason,
  status,
  upstream,
  session,
}: McpFailure) => {
  const http = status === undefined ? "" : ` (HTTP ${status})`;
  const answered = upstreamText(upstream, "The server answered with JSON-RPC error");
  const stage =
    phase === "connect" || phase === "transport"
      ? "connecting"
      : phase === "call"
        ? "calling a tool"
        : "listing its tools";
  const instructions =
    "Use the reported phase and error to identify the failure. Check the server URL, transport or access settings only when relevant. Do not expose credentials.";
  switch (reason) {
    case "timeout":
      if (phase === "call")
        return {
          title: "MCP server did not answer the tool call",
          description: `The app’s MCP server did not answer the tool call in time, so Executor stopped waiting. The server may still finish it.${answered}`,
          recovery: {
            action: "You may retry once. If it times out again, investigate before repeating it.",
            instructions:
              "The server may still complete the first attempt. For a read, you may retry once; if it times out again, check the server’s status before repeating it. Reduce the input only if that still meets the task. Do not expose credentials.",
          },
          retryable: true,
        };
      return {
        title: "MCP server did not respond",
        description: `The app’s MCP server did not respond in time while ${stage}.${answered}`,
        recovery: {
          action: "Try again later. If this continues, check the MCP server’s status.",
          instructions,
        },
        retryable: true,
      };
    case "unauthorized":
      return {
        title: "MCP server rejected the credentials",
        description: `The app’s MCP server rejected the credentials${http}.${answered}`,
        recovery: {
          action:
            "Check how the request authenticates. Update credentials or reconnect only if the evidence requires it.",
          instructions,
        },
        retryable: false,
      };
    case "invalid_response":
      return {
        title: "MCP server response not supported",
        description: `The app’s MCP server returned a response Executor could not use while ${stage}, such as an unreadable message or an address on another origin.${answered}`,
        recovery: {
          action: "Check the response compatibility and the app’s MCP server configuration.",
          instructions,
        },
        retryable: false,
      };
    case "invalid_input":
      return phase === "call"
        ? {
            title: "Tool input could not be used",
            description:
              "The app reported that it could not use the input as the MCP tool’s arguments.",
            recovery: {
              action: "Pass the tool an object that matches its input schema.",
              instructions:
                "The input could not be encoded as the tool's arguments. Pass an object that matches the tool's input schema; a call with corrected input is a new call.",
            },
            retryable: false,
          }
        : {
            title: "MCP server settings are invalid",
            description: `The app’s MCP server URL or settings are invalid.${answered}`,
            recovery: { action: "Correct the app’s MCP server URL or settings.", instructions },
            retryable: false,
          };
    case "request":
      if (status === 408 || status === 425)
        return {
          title: "MCP server asked to retry",
          description: `The app’s MCP server returned HTTP ${status} while ${stage}.${answered}`,
          recovery: {
            action:
              "Try again later, at most once. If it fails again, check the MCP server’s status.",
            instructions,
          },
          retryable: true,
        };
      if (status === 404 && phase === "discover" && session === true)
        return {
          title: "MCP session may have expired",
          description: `The app reported HTTP 404 while listing tools with a session; the server may no longer recognize it.${answered}`,
          recovery: {
            action:
              "Try again. If this continues, check that the MCP server keeps its sessions, for example across all of its instances.",
            instructions,
          },
          retryable: true,
        };
      if (status !== undefined)
        return {
          title: "MCP server refused the request",
          description: `The app’s MCP server refused the request while ${stage}${http}.${answered}`,
          recovery: {
            action: "Check the app’s MCP server URL and access requirements.",
            instructions,
          },
          retryable: false,
        };
      return upstream === undefined
        ? phase === "transport"
          ? {
              title: "MCP server did not answer",
              description: `Executor’s request to the app’s MCP server failed before the server answered, while ${stage}.`,
              recovery: {
                action: "Try again. If this continues, check the MCP server’s address and status.",
                instructions,
              },
              retryable: true,
            }
          : phase === "call"
            ? {
                title: "Tool call ended without an answer",
                description:
                  "The request to the app’s MCP server failed before the server answered the tool call, so Executor cannot tell whether the server ran it.",
                recovery: {
                  action:
                    "Retry at most once. If it fails again, check the server’s status and connection.",
                  instructions: `For a read, retry at most once. If it fails again, check the server’s status and connection. ${instructions}`,
                },
                retryable: true,
              }
            : {
                title: "MCP server request failed",
                description: `The request to the app’s MCP server failed while ${stage}.`,
                recovery: {
                  action: "Try again once. If it fails again, check the MCP server’s status.",
                  instructions,
                },
                retryable: true,
              }
        : {
            title: "MCP server returned an error",
            description: `The app’s MCP server returned an error while ${stage}.${answered}`,
            recovery: {
              action: "Read the server’s error to determine the next step.",
              instructions,
            },
            retryable: false,
          };
  }
};

/** The errors an app's framework answers with when it cannot evaluate the app without details. */
const FrameworkError = Schema.Literals([
  "HostRequestInvalid",
  "HostAccountsInvalid",
  "HostDeclarationInvalid",
  "HostEvaluationFailed",
]);

/**
 * What failed when the app's definition could not be evaluated and neither the app's code nor a
 * service it called stated an error: the app's Worker, the build Executor keeps for it, the host
 * protocol the build speaks, or the app's framework, which answered without details.
 */
export const EvaluationRuntime = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("worker"),
    /** The failure the runtime's error matched, absent when the runtime reported none. */
    failure: Schema.optional(RuntimeFailure),
    /**
     * The host's connection to the runtime never formed, so nothing was sent to it (`failure` is
     * then `disconnected`, as older readers expect; they drop this field).
     */
    notSent: Schema.optional(Schema.Literal(true)),
  }),
  Schema.Struct({ kind: Schema.Literal("build") }),
  Schema.Struct({
    kind: Schema.Literal("protocol"),
    protocol: Schema.Int,
    supported: Schema.Array(Schema.Int),
  }),
  Schema.Struct({ kind: Schema.Literal("framework"), error: FrameworkError }),
]);
export type EvaluationRuntime = typeof EvaluationRuntime.Type;

/**
 * The runtime failures only the host's own code sets: its read of the build, its protocol check,
 * and its account handling. Every other kind is matched from the text a failed call rejected with,
 * which the app's isolate can produce, the runtime's own messages included.
 */
const hostRuntimeFailures: ReadonlySet<RuntimeFailure> = new Set([
  "build",
  "unsupported",
  "managed",
  "unloading",
]);
const loadingInstructions =
  "This happened while Executor loaded the app's definition, before any tool ran. Do not change the app's accounts to work around it.";
const rebuild = {
  action: "Rebuild the app on this host’s apps version and deploy it again.",
  instructions: `${loadingInstructions} Read framework.release for the apps version this host runs, pin it in the app's package.json, deploy the app again, and verify that its tools load.`,
};
const retryOnce = (then: string, instructions: string) => ({
  action: `Try again once. If it fails the same way, ${then}`,
  instructions: `${loadingInstructions} Retry the unchanged request at most once. ${instructions} Verify that the app's tools load after the repair.`,
});
const reportReference =
  "If it fails again, report the failure with the reference shown beside this error, if any, and check what the app's recent changes run while it lists its tools.";

/** What a runtime that could not be reached says: nothing was sent to the app. */
const unreachablePresentation = {
  description: "Executor could not connect to the app runtime, so nothing was sent to the app.",
  recovery: retryOnce(
    "check that Executor's app runtime is running.",
    "Executor could not open its connection to the app runtime, so nothing was sent to the app. Executor's log records when the app runtime stops or is replaced.",
  ),
  retryable: true,
};

/** What the app's Worker failure says and what to do about it. */
const workerPresentation = (failure: RuntimeFailure | undefined) => {
  const stopped = "The app’s Worker stopped without an answer from the app’s code";
  const description =
    failure === undefined
      ? `${stopped}, and the runtime did not report why.`
      : failure === "unrecognized"
        ? `${stopped}, for a reason the runtime did not recognize.`
        : hostRuntimeFailures.has(failure)
          ? `${runtimeFailures[failure]}.`
          : `${stopped}. Its error matches this cause, which Executor has not confirmed: ${runtimeFailures[failure]}.`;
  switch (failure) {
    case "memory":
    case "cpu":
    case "timeout":
    case "too-large":
      return {
        description,
        recovery: retryOnce(
          "stop retrying it unchanged and investigate. If the app was built on an older apps version than this host’s, rebuild it on this host’s version and deploy it again; if it already runs this host’s version, or still fails, reduce the work the app does to list its tools.",
          "A resource limit matches this failure. A first load can do work the next one reuses, such as compiling a large API definition into the app's cache, so one retry may succeed. If it fails the same way, stop retrying the unchanged request, even though a later attempt might succeed, and investigate what listing the app's tools costs. Compare the apps version in the app's package.json with framework.release, the version this host runs. If the app's version is older, for example a catalog app installed before a framework fix, pin this host's version and deploy the app again: an older apps version can spend far more work listing a large API. If the versions are the same, or the rebuilt app still fails, find what the app's factory and tool loaders do while listing, such as fetching or parsing a large API definition or building many tools, and reduce it: expose fewer tools, or keep a large definition in the app's cache.",
        ),
        retryable: true,
      };
    case "cold-start":
      return {
        description,
        recovery: retryOnce(
          "check that the app’s modules load without throwing.",
          "A Worker that could not be loaded matches this failure, such as a module whose top-level code throws or an import that cannot be resolved. Check the app's modules and imports, then deploy it again.",
        ),
        retryable: true,
      };
    case "hung":
      return {
        description,
        recovery: retryOnce(
          "check that the app’s factory does not wait on something that never finishes.",
          "A Worker that can never answer matches this failure, such as code that awaits a promise nothing settles.",
        ),
        retryable: true,
      };
    case "invalid-reply":
      return {
        description,
        recovery: retryOnce(
          "rebuild the app on this host’s apps version.",
          "An answer that does not match the host protocol matches this failure, such as one from an app built on another apps version. Read framework.release for the apps version this host runs, pin it in the app's package.json and deploy the app again.",
        ),
        retryable: true,
      };
    case "build":
      return {
        description,
        recovery: retryOnce(
          "deploy the app again.",
          "Executor could not read the build it keeps for the app's current deployment. Deploying the app's source again creates a new build.",
        ),
        retryable: true,
      };
    case "unsupported":
    case "managed":
      return { description, recovery: rebuild, retryable: false };
    case "unloading":
      return {
        description: `${runtimeFailures.unloading}, so nothing was sent to the app.`,
        recovery: retryOnce(
          "report the failure with its reference.",
          `Executor waited for the app's previous Worker to unload before loading it again, and it did not finish, so nothing was sent to the app. ${reportReference}`,
        ),
        retryable: true,
      };
    default:
      return {
        description,
        recovery: retryOnce(
          "report the failure with its reference.",
          `This does not show whether the app's code or Executor's runtime caused it. ${reportReference}`,
        ),
        retryable: true,
      };
  }
};

/** What the framework's answer without details reports. */
const frameworkFailures: Record<typeof FrameworkError.Type, string> = {
  HostRequestInvalid: "it could not read Executor’s request",
  HostAccountsInvalid: "the accounts Executor sent do not match the ones the app declares",
  HostDeclarationInvalid: "the app’s tools or skills are declared in a way it cannot host",
  HostEvaluationFailed:
    "evaluating the app failed; builds on older apps versions report no further detail",
};

interface LoadingText {
  readonly title: string;
  readonly summary: string;
}
const loadingText = (loading: "skills" | undefined): LoadingText =>
  loading === "skills"
    ? { title: "Skills could not be loaded", summary: "Executor could not load this app’s skills." }
    : {
        title: "Tools could not be loaded",
        summary: "Executor could not load this app’s tool definitions.",
      };

/** Present a failure of the app's runtime, build or framework while loading its definition. */
const runtimePresentation = (
  runtime: EvaluationRuntime,
  { title, summary }: LoadingText,
): CausePresentation => {
  const loaded = (description: string) => `${summary} ${description}`;
  switch (runtime.kind) {
    case "worker":
    case "build": {
      const { description, ...rest } =
        runtime.kind === "worker" && runtime.notSent === true
          ? unreachablePresentation
          : workerPresentation(runtime.kind === "build" ? "build" : runtime.failure);
      return { title, description: loaded(description), ...rest };
    }
    case "protocol":
      return {
        title: "App build is not supported",
        description: loaded(
          `This app’s apps framework uses host protocol ${runtime.protocol}; this host runs protocol ${runtime.supported.join(", ")}.`,
        ),
        recovery: rebuild,
        retryable: false,
      };
    case "framework":
      return {
        title,
        description: loaded(
          `The app’s framework answered ${runtime.error} without details: it reported that ${frameworkFailures[runtime.error]}.`,
        ),
        recovery: retryOnce(
          "rebuild the app on this host’s apps version.",
          `The app's framework reported this, so Executor has not confirmed its cause. An app built on an apps version far from this host's is a common one.${runtime.error === "HostDeclarationInvalid" ? " Check the app's tool and skill declarations too, such as duplicate tool names or invalid schemas." : ""} Read framework.release for the apps version this host runs, pin it in the app's package.json and deploy the app again.`,
        ),
        retryable: true,
      };
  }
};

/** What traces record for a runtime failure: closed literals only. */
const recordedRuntime = (runtime: EvaluationRuntime) => {
  switch (runtime.kind) {
    case "worker":
      return `the app's Worker failed (${runtime.failure ?? "unreported"})`;
    case "build":
      return "the app's build could not be read";
    case "protocol":
      return "the app's build uses a host protocol this host does not run";
    case "framework":
      return `the app's framework answered ${runtime.error}`;
  }
};

/** The runtime failure an evaluation's error reports, if it is one. */
const evaluationRuntime = (error: unknown): EvaluationRuntime | undefined => {
  if (Schema.is(RuntimeProtocolFailed)(error))
    return {
      kind: "worker",
      ...(error.reason === undefined ? {} : { failure: error.reason }),
      ...(error.notSent === true ? { notSent: true as const } : {}),
    };
  if (Schema.is(RuntimeBuildUnavailable)(error)) return { kind: "build" };
  if (Schema.is(RuntimeProtocolUnsupported)(error))
    return { kind: "protocol", protocol: error.protocol, supported: error.supported };
  if (Schema.is(HostRequestInvalid)(error))
    return { kind: "framework", error: "HostRequestInvalid" };
  if (Schema.is(HostAccountsInvalid)(error))
    return { kind: "framework", error: "HostAccountsInvalid" };
  if (Schema.is(HostDeclarationInvalid)(error))
    return { kind: "framework", error: "HostDeclarationInvalid" };
  if (Schema.is(HostEvaluationFailed)(error))
    return { kind: "framework", error: "HostEvaluationFailed" };
  return undefined;
};

/**
 * Evaluating the app's live definition failed before any tool ran. With `mayHaveWritten`, it
 * failed during a call that may write, after the host handed the call to the app's code, which
 * includes its factory: that code may have made changes before the failure, whatever it reports.
 */
export const AppEvaluationFailed = UserFacingError.define({
  tag: "AppEvaluationFailed",
  status: 502,
  fields: {
    app: AppId,
    version: VersionId,
    reason: Schema.String,
    /** Present when the app's skills were being loaded; absent for its tools. */
    loading: Schema.optional(Schema.Literal("skills")),
    /** Present when a packaged skill file that cannot be read keeps the app's skills from loading. */
    skillFile: Schema.optional(SkillFileProblem),
    /** Present when the app's remote skill loader caused the failure. */
    skills: Schema.optional(
      Schema.Struct({
        reason: SkillLoadFailed.fields.reason,
        message: SkillLoadFailed.fields.message,
        status: SkillLoadFailed.fields.status,
        missing: SkillLoadFailed.fields.missing,
      }),
    ),
    /** Present when the app's own code threw while loading its definition. */
    failure: Schema.optional(AppFailure),
    /**
     * Present when the app's MCP server failed before a request reached a tool: while connecting,
     * including the session a tool call opens, or while listing its tools.
     */
    mcp: Schema.optional(McpFailure),
    /**
     * Present when the app's Worker, its build or its framework failed without an error of the
     * app's own: the runtime failure Executor observed or matched.
     */
    runtime: Schema.optional(EvaluationRuntime),
    mayHaveWritten: MayHaveWritten,
  },
  recorded: ({ skillFile, skills, mcp, failure, runtime }) =>
    `Tools could not be loaded: ${
      skillFile !== undefined
        ? `a packaged skill file cannot be read (${skillFile.reason})`
        : mcp !== undefined
          ? recordedMcp(mcp)
          : failure !== undefined
            ? recordedApp(failure)
            : skills !== undefined
              ? `the app's skill source failed (${skills.reason})${recordedStatus(skills.status)}`
              : runtime !== undefined
                ? recordedRuntime(runtime)
                : "the app's definition could not be evaluated"
    }`,
  presentation: callPresentation(({ loading, skillFile, skills, mcp, failure, runtime }) =>
    skillFile !== undefined
      ? skillFilePresentation(skillFile)
      : mcp !== undefined
        ? mcpFailurePresentation(mcp)
        : runtime !== undefined && failure === undefined
          ? runtimePresentation(runtime, loadingText(loading))
          : failure !== undefined
            ? (hostApiChanging(failure) ?? {
                title: loadingText(loading).title,
                description: `${loadingText(loading).summary} ${appFailureText(failure)}`,
                recovery: openapiSourceFailure(failure)
                  ? openapiSourceRecovery
                  : {
                      action:
                        "Try again. If this continues, investigate this error and fix its cause.",
                      instructions: `The app's factory or dynamic tool loader failed with this error. It does not show whether the cause is the app's code, a service the app calls, or Executor, such as its storage or network. A transient cause, such as an unavailable upstream, may clear on retry. Otherwise find where the error is raised and what caused it, fix the cause, and verify that the app's tools load. Error: ${appFailureText(failure)}`,
                    },
                retryable: true,
              })
            : skills === undefined
              ? {
                  title: loadingText(loading).title,
                  description: loadingText(loading).summary,
                  recovery: {
                    action:
                      "Try again. If this continues, copy the fix prompt to investigate the app.",
                    instructions: evaluationInstructions,
                  },
                  retryable: true,
                }
              : skillPresentation(skills),
  ),
});
/** Parsed evaluation failure; raw runtime diagnostics never enter its presentation. */
export type AppEvaluationFailed = typeof AppEvaluationFailed.Type;
/**
 * Whether Executor's own code found that the app's definition could not load: it could not read
 * the app's build, the build speaks a host protocol this host does not run, or the build cannot
 * receive the accounts the host handles. Every other evaluation failure reaches the host through
 * code the app controls, which can raise it while its tools are listed or called.
 */
export const hostObservedEvaluation = ({ runtime }: AppEvaluationFailed) =>
  runtime?.kind === "build" ||
  runtime?.kind === "protocol" ||
  (runtime?.kind === "worker" &&
    runtime.failure !== undefined &&
    hostRuntimeFailures.has(runtime.failure));

/**
 * A tool listing ran longer than a caller waits, or than its bound with nobody waiting, or was
 * stopped before it finished. While it still runs, callers with a shorter wait, and briefly after
 * it gave up, every reader, are told this at once rather than wait for the same slow app again.
 */
export const ToolListingTimedOut = UserFacingError.define({
  tag: "ToolListingTimedOut",
  status: 504,
  fields: {
    app: AppId,
    version: VersionId,
    elapsedMs: Schema.Number,
    /** The listing is still running in the background. */
    running: Schema.Boolean,
  },
  recorded: ({ elapsedMs, running }) =>
    running
      ? `Listing the app's tools has run for ${elapsedMs}ms, longer than this request waits`
      : `Listing the app's tools timed out after ${elapsedMs}ms`,
  presentation: ({ elapsedMs, running }) => ({
    title: "App tools did not load in time",
    description: running
      ? `Listing this app's tools timed out: it has been running for ${elapsedMs}ms, longer than this request waits, so the app is unavailable until it finishes.`
      : `Listing this app's tools timed out after ${elapsedMs}ms, so the app is unavailable until a later listing finishes.`,
    retryable: true,
    recovery: {
      action:
        "Try again shortly. If this continues, check that the app's upstream server responds.",
      instructions:
        "Tell the user this app's tools could not be listed in time; its server may be slow or offline. Its tools cannot be called until a listing finishes. Other apps remain usable.",
    },
  }),
});
export type ToolListingTimedOut = typeof ToolListingTimedOut.Type;

/**
 * The server bounds the memory that tool listings take together. This app's listing waited
 * `waitedMs` for room and gave up. Nothing is wrong with the app.
 */
export const ToolListingBusy = UserFacingError.define({
  tag: "ToolListingBusy",
  status: 503,
  fields: { app: AppId, version: VersionId, waitedMs: Schema.Number },
  recorded: ({ waitedMs }) =>
    `The server was preparing other large tool lists for ${waitedMs}ms, longer than this request waits`,
  presentation: ({ waitedMs }) => ({
    title: "Server is busy with large tool lists",
    description: `This app has a large tool list, and the server prepares only a few of those at once. This request waited ${waitedMs}ms for its turn.`,
    retryable: true,
    recovery: {
      action: "Try again in a few seconds.",
      instructions:
        "Repeat the same request after a few seconds. The app and its accounts work; do not change them. To read less at once, get one tool by name or search the app's tools.",
    },
  }),
});
export type ToolListingBusy = typeof ToolListingBusy.Type;

const searchFailures = {
  unsaved: "Executor could not save this app's tools for search, so search cannot rank them.",
  removed:
    "The tools this execution found for this app are no longer kept for search: a newer listing replaced them long enough ago that they were removed.",
} as const;
/**
 * Search cannot rank an app target's tools: its rows could not be saved, or the listing an
 * execution found was since removed. Search reports the app unavailable instead of ranking none
 * of its tools, which would look like an app without matches.
 */
export const ToolSearchUnavailable = UserFacingError.define({
  tag: "ToolSearchUnavailable",
  status: 503,
  fields: {
    app: AppId,
    reason: Schema.Literals(["unsaved", "removed"]),
  },
  recorded: ({ reason }) => searchFailures[reason],
  presentation: ({ reason }) => ({
    title: "App tools are not searchable",
    description: searchFailures[reason],
    retryable: reason === "unsaved",
    recovery:
      reason === "unsaved"
        ? {
            action:
              "Try again. If this continues, copy the fix prompt into your agent to check Executor’s storage.",
            instructions:
              "Check Executor’s storage availability and safe diagnostics for the failed tool search write. Do not change the app or its accounts to work around a storage failure. Other apps remain searchable.",
          }
        : {
            action: "Search again in a new execute.",
            instructions:
              "Tell the user this execution ran long enough that the app's earlier tool listing was removed. A new execute finds the current listing. Other apps remain searchable.",
          },
  }),
});
export type ToolSearchUnavailable = typeof ToolSearchUnavailable.Type;

/**
 * Search found an app's tools in rows kept from an earlier listing, because listing the app again
 * failed in its code or its upstream. The tools are still searched; this says they may be out of
 * date and why. `cause` is the failure's own curated description.
 */
export const ToolSearchStale = UserFacingError.define({
  tag: "ToolSearchStale",
  status: 503,
  fields: {
    app: AppId,
    listedAt: Schema.Number,
    cause: Schema.String,
  },
  recorded: () => "Search served an app's earlier tool listing because listing it again failed",
  presentation: ({ listedAt, cause }) => ({
    title: "App tools may be out of date",
    description: `Search shows this app's tools as they were listed at ${new Date(listedAt).toISOString()}, because listing them again failed: ${cause}`,
    retryable: true,
    recovery: {
      action:
        "Use the tools shown. If a call fails, check that the app's upstream server responds.",
      instructions:
        "Tell the user this app's tools come from an earlier listing because listing them again failed. Its tools can still be called; a call may fail for the same reason. Other apps are current.",
    },
  }),
});
export type ToolSearchStale = typeof ToolSearchStale.Type;

export const ToolSearchAccountsNotLinked = UserFacingError.define({
  tag: "ToolSearchAccountsNotLinked",
  status: 409,
  fields: {
    app: AppId,
    names: Schema.Array(Schema.String),
    url: Schema.String,
  },
  recorded: () =>
    "Search showed an app's tools without those of accounts the caller has not linked",
  presentation: ({ names, url }) => ({
    title: "Link your account to see more of this app's tools",
    description: `Some of this app's tools come from your own ${names.join(", ")} account, which you have not linked. Link it at ${url} to see and use them.`,
    retryable: true,
    recovery: {
      action: `Link ${names.join(", ")} at ${url}, then search again.`,
      instructions: `Tell the user this app has more tools once they link their own ${names.join(", ")} account at ${url}. Never link or substitute another person's account. The tools shown can be used now.`,
    },
  }),
});
export type ToolSearchAccountsNotLinked = typeof ToolSearchAccountsNotLinked.Type;

export const ToolSearchListPartial = UserFacingError.define({
  tag: "ToolSearchListPartial",
  status: 413,
  fields: {
    app: AppId,
    listed: Schema.Number,
    held: Schema.Number,
  },
  recorded: () => "Search showed the part of a caller's tool list that it holds",
  presentation: ({ listed, held }) => {
    const missing = `${(listed - held).toLocaleString("en")} ${listed - held === 1 ? "is" : "are"}`;
    const fact = `Your tool list from this app has ${listed.toLocaleString("en")} tools; search holds the first ${held.toLocaleString("en")}, so ${missing} not shown. They can still be called by name.`;
    return {
      title: "Search shows part of this app's tools",
      description: fact,
      retryable: false,
      recovery: { action: `${missing} not shown.`, instructions: fact },
    };
  },
});
export type ToolSearchListPartial = typeof ToolSearchListPartial.Type;

export const ToolSearchPartUnavailable = UserFacingError.define({
  tag: "ToolSearchPartUnavailable",
  status: 502,
  fields: {
    app: AppId,
    prefix: Schema.NullOr(Schema.String),
    kind: Schema.String,
    cause: Schema.String,
  },
  recorded: () => "Search showed an app's tools without a part that did not list",
  presentation: ({ prefix, cause }) => {
    const part = prefix === null ? "The app's own tools" : `The tools under “${prefix}”`;
    const said = cause.trimEnd();
    const fact = `${part} did not list: ${said}${/[.!?]$/u.test(said) ? "" : "."} The rest of this app's tools are listed.`;
    return {
      title: "Part of this app's tools did not list",
      description: fact,
      retryable: false,
      recovery: { action: `${part} did not list.`, instructions: fact },
    };
  },
});
export type ToolSearchPartUnavailable = typeof ToolSearchPartUnavailable.Type;

/** Why renewing an account's refused credentials failed, as resolving them reports it. */
export const RenewalFailure = Schema.Union([
  OAuthReconnectRequired,
  OAuthRenewalFailed,
  StorageError,
  CredentialsError,
]);
export type RenewalFailure = typeof RenewalFailure.Type;

/**
 * What to do about a renewal that failed after a call that may write was dispatched. The
 * renewal's own recovery is written for an operation that may be repeated, so it is replaced: a
 * failure Executor's storage caused names what to check, a reconnect or a non-temporary refusal
 * keeps its steps. A temporary refusal is not renewed again until access is due for renewal or
 * refused again, so its recovery says only what may trigger renewal and when to reconnect, and
 * leaves out its own advice.
 */
const renewalRecovery = (
  failure: RenewalFailure,
): Pick<CausePresentation, "recovery" | "forWrite"> => {
  switch (failure._tag) {
    case "StorageError":
      return {
        recovery: {
          action: "Check Executor’s storage availability.",
          instructions: failure.recovery.instructions,
        },
      };
    case "CredentialsError":
      return {
        recovery: {
          action: "Check Executor’s credential storage and encryption-key availability.",
          instructions: failure.recovery.instructions,
        },
      };
    case "OAuthReconnectRequired":
      return { recovery: failure.recovery };
    case "OAuthRenewalFailed":
      return failure.retryable
        ? {
            recovery: {
              action:
                "Respect any wait specified by the renewal error; a later safe read that uses this account may trigger renewal when access is due for renewal or rejected again.",
              instructions:
                "If renewal keeps failing, inspect its error and reconnect only when the service indicates it is needed.",
            },
            forWrite: true,
          }
        : { recovery: failure.recovery };
  }
};

/** Recognized provider failure, enriched only with trusted selected-account metadata. */
export const AppProviderFailed = UserFacingError.define({
  tag: "AppProviderFailed",
  status: 502,
  fields: {
    app: AppId,
    version: VersionId,
    reason: ProviderError.fields.reason,
    status: ProviderError.fields.status,
    /** Whether the service failed while connecting, listing the app's tools or running one. */
    phase: ProviderError.fields.phase,
    /** The error code and description the service stated, with account secrets replaced. */
    upstream: ProviderError.fields.upstream,
    account: Schema.optional(
      Schema.Struct({ id: AccountId, label: Schema.String, provider: Schema.String }),
    ),
    /**
     * The service refused the account's credentials during a call Executor does not repeat, and
     * Executor has since renewed them. That is a call that may write, which may have made changes
     * before the refusal, or a query only its tool declares reads, whose claim the app has not
     * confirmed. A later call uses the renewed credentials.
     */
    credentialsRenewed: Schema.optional(Schema.Literal(true)),
    /**
     * The service refused the account's credentials during a call that may write, and renewing
     * them failed with this error. The call was not repeated.
     */
    renewalFailure: Schema.optional(RenewalFailure),
    mayHaveWritten: MayHaveWritten,
  },
  recorded: ({ reason, status, phase }) =>
    `The connected service failed (${reason})${recordedStatus(status)}${phaseText(phase)}`,
  presentation: callPresentation(
    ({ reason, status, phase, upstream, account, credentialsRenewed, renewalFailure }) => {
      const service = account === undefined ? "The connected service" : account.provider;
      const target = account === undefined ? "" : ` for account “${account.label}”`;
      /** The HTTP status, then the phase the failure happened in. */
      const context = `${status === undefined ? "" : ` (HTTP ${status})`}${phaseText(phase)}`;
      const reported = upstreamText(upstream, "The service reported");
      const instructions =
        "Do not print credentials or raw responses, switch accounts, or change authentication methods automatically.";
      switch (reason) {
        case "unavailable":
          return {
            title: "Service temporarily unavailable",
            description: `${service} returned a server error${context}.${reported}`,
            recovery: {
              action:
                "Wait at least 30 seconds before trying again, at most twice. If it keeps failing, report the repeated server error.",
              instructions: `The response does not identify the root cause. Check service status and request-specific diagnostics if available. Do not change credentials without authentication evidence. ${instructions}`,
            },
            retryable: true,
          };
        case "unauthorized":
          if (credentialsRenewed === true)
            return {
              title: "Access restored; call not repeated",
              description: `${service} rejected the credentials${target}${context}.${reported} Access was restored. This call was not repeated; earlier steps may have changed data. Check the result and retry only if the user chooses.`,
              recovery: {
                action: "Check the result and retry only if the user chooses.",
                instructions: `Access was restored, but this call was not repeated, and earlier steps of it may have changed data. Check what it did before anything else, and retry only if the user chooses. ${instructions}`,
              },
              retryable: false,
            };
          if (renewalFailure !== undefined)
            return {
              title: renewalFailure.title,
              description: `${service} rejected the credentials${target}${context}.${reported} Renewing the account’s access failed: ${renewalFailure.description}`,
              ...renewalRecovery(renewalFailure),
              retryable: false,
            };
          return {
            title: "Authentication failed",
            description: `${service} rejected the credentials${target}${context}.${reported}`,
            recovery: {
              action:
                "Check how the request authenticates. Update credentials or reconnect only if the evidence requires it.",
              instructions: `The provider rejected authentication. This does not establish whether credentials are expired, revoked, missing, or sent incorrectly. ${instructions}`,
            },
            retryable: false,
          };
        case "forbidden":
          return {
            title: "Permission required",
            description: `${service} reported insufficient permission${target}${context}.${reported}`,
            recovery: {
              action: "Check the account’s permissions and the service’s access requirements.",
              instructions: `The provider explicitly reported insufficient permission. Do not invent required scopes or organization approval requirements. ${instructions}`,
            },
            retryable: false,
          };
        case "rate_limited": {
          const title = "Service rate limit reached";
          const action = "Wait for the service’s rate limit to reset before trying again.";
          const share = statedYouTubeShare(upstream);
          if (share !== undefined)
            return {
              title,
              description: share,
              recovery: { action, instructions },
              retryable: false,
            };
          return {
            title,
            description: `${service} is limiting requests${target}${context}.${reported}`,
            recovery: {
              action,
              instructions: `The service reported a rate limit, so the credentials and permissions are not the problem. Wait for the retry time it states. If it states none, wait a second before trying again, double the wait each time, and run fewer calls at once. ${instructions}`,
            },
            retryable: true,
          };
        }
        case "rejected":
          return {
            title: "Service rejected the request",
            description: `${service} refused the request${target}${context}.${reported === "" ? " We could not identify the cause from the available error details." : reported}`,
            recovery: {
              action: "Check the service’s access requirements and rate limits.",
              instructions: `A forbidden HTTP response alone does not prove invalid credentials, insufficient scopes, SSO restrictions, or a rate limit. ${instructions}`,
            },
            retryable: false,
          };
      }
    },
  ),
});
/** Safe, decoded provider failure with product recovery guidance. */
export type AppProviderFailed = typeof AppProviderFailed.Type;

/** Builds from before failure details existed send none; keep their generic reason. */
export const appFailure = ({
  source,
  errorName,
  code,
  message,
  fields,
}: {
  readonly source?: AppFailure["source"];
  readonly errorName?: string;
  readonly code?: string;
  readonly message?: string;
  readonly fields?: AppFailure["fields"];
}) =>
  source === undefined || errorName === undefined || message === undefined
    ? Option.none<AppFailure>()
    : Option.some<AppFailure>({
        source,
        errorName,
        message,
        ...(code === undefined ? {} : { code }),
        ...(fields === undefined ? {} : { fields }),
      });

/**
 * Keep a skill loader's or MCP server's safe fields, the error the app's own factory or loader
 * raised, or the runtime failure that stopped the app's Worker, build or framework. Only an error
 * none of them describes stays generic.
 */
export const evaluationFailure = (
  identity: { app: AppId; version: VersionId },
  error: unknown,
  reason = "App evaluation failed",
  loading?: "skills",
) => {
  const failure =
    Schema.is(HostEvaluationFailed)(error) || Schema.is(HostDeclarationInvalid)(error)
      ? appFailure(error)
      : Option.none<AppFailure>();
  const runtime = Option.isNone(failure) ? evaluationRuntime(error) : undefined;
  return new AppEvaluationFailed({
    app: identity.app,
    version: identity.version,
    reason,
    ...(loading === undefined ? {} : { loading }),
    ...(Schema.is(SkillLoadFailed)(error)
      ? {
          skills: {
            reason: error.reason,
            ...(error.message ? { message: error.message } : {}),
            ...(error.status === undefined ? {} : { status: error.status }),
            ...(error.missing === undefined ? {} : { missing: error.missing }),
          },
        }
      : {}),
    ...Option.match(failure, { onNone: () => ({}), onSome: (failure) => ({ failure }) }),
    ...(runtime === undefined ? {} : { runtime }),
    ...(Schema.is(McpError)(error) ? { mcp: mcpFailure(error) } : {}),
  });
};

/**
 * What a router that could not list its tools reports to a caller of the listing, such as MCP
 * discovery. A provider failure here names no account; a call into the router attributes it to
 * the selected account.
 */
export const routerFailure = (
  identity: { app: AppId; version: VersionId },
  error: HostRouterError,
) =>
  Schema.is(ProviderError)(error)
    ? new AppProviderFailed({
        ...identity,
        reason: providerReason(error),
        ...(error.status === undefined ? {} : { status: error.status }),
        ...(error.phase === undefined ? {} : { phase: error.phase }),
        ...(error.upstream === undefined ? {} : { upstream: error.upstream }),
      })
    : evaluationFailure(identity, error);

const toolNotFound = ({ tool }: { readonly tool: ToolName }): RefusalCopy => {
  const description = `The app does not expose a tool named “${tool}”.`;
  const recovery = {
    action: "Search the app’s tools again and call one it lists.",
    instructions:
      "The tool may have been removed or renamed since its name was found, such as when the API behind an app drops an operation. Search the app’s tools for the current name before calling again.",
  };
  return {
    message: `${description} It may have been removed or renamed: search the app’s tools again and call one it lists.`,
    title: "Tool not found",
    description,
    recovery,
  };
};
/**
 * This evaluated app does not expose the named tool. With `mayHaveWritten`, the app's reply to a
 * call that may write said so after the app's code received the call, as for every refusal below.
 */
export const ToolNotFound = ApiError.define({
  tag: "ToolNotFound",
  status: 404,
  fields: { app: AppId, version: VersionId, tool: ToolName, mayHaveWritten: MayHaveWritten },
  message: refusalMessage(toolNotFound),
  recorded: () => "The app does not expose the requested tool",
});
export type ToolNotFound = typeof ToolNotFound.Type;

/** Whether a tool reads or writes; callers name it so storage is opened in the right mode. */
export const ToolKind = Schema.Literals(["query", "mutation"]);
export type ToolKind = typeof ToolKind.Type;

const toolKindMismatch = ({
  tool,
  requested,
  actual,
}: {
  readonly tool: ToolName;
  readonly requested: ToolKind;
  readonly actual: ToolKind;
}): RefusalCopy => {
  const description = `The tool “${tool}” is a ${actual}, but it was called as a ${requested}.`;
  return {
    message: `${description} Call it as a ${actual}.`,
    title: "Tool kind changed",
    description,
    recovery: {
      action: `Call the tool again as a ${actual}.`,
      instructions: `Executor checks a tool’s kind before it starts, so “${tool}” did not run. Search the app’s tools for its current kind and input, then call it as a ${actual}.`,
    },
  };
};
/**
 * The tool exists with the other kind; the caller calls it again with `actual`. The app's
 * framework reports this before the tool's handler starts, so the tool did not run.
 */
export const ToolKindMismatch = ApiError.define({
  tag: "ToolKindMismatch",
  status: 409,
  fields: {
    app: AppId,
    version: VersionId,
    tool: ToolName,
    requested: ToolKind,
    actual: ToolKind,
    mayHaveWritten: MayHaveWritten,
  },
  message: refusalMessage(toolKindMismatch),
  recorded: ({ requested, actual }: { readonly requested: ToolKind; readonly actual: ToolKind }) =>
    `The tool is a ${actual}, but it was called as a ${requested}`,
});
export type ToolKindMismatch = typeof ToolKindMismatch.Type;

/** How input problems read; supplied values are never included. */
const inputProblems =
  "Each problem names an input path and what that path expects: a type, the values the schema allows, an object's keys (? marks an optional key, ... marks other keys allowed), an unexpected key to remove, or the alternatives a union accepts. For a union, pick one alternative and set the key that tells them apart; the problems after it are for the closest alternative. Nest each field where the tool's input type from tools.search or tools.search.describe places it";
const inputInvalid = ({ problems }: { readonly problems: ReadonlyArray<string> }): RefusalCopy => {
  const description = `Input failed validation: ${problems.join("; ")}`.slice(0, 4096);
  return {
    message: description,
    title: "Input failed validation",
    description,
    recovery: {
      action: "Change the input to the shape each problem expects, then call the tool again.",
      instructions: `${inputProblems}, then retry.`,
    },
  };
};
/**
 * The tool input did not match its declared schema. The app states its problems, which name the
 * caller's keys and paths and the schema's keys, values and patterns; only the caller reads them.
 */
export const InputInvalid = ApiError.define({
  tag: "InputInvalid",
  status: 422,
  fields: {
    app: AppId,
    version: VersionId,
    tool: ToolName,
    problems: Schema.Array(Schema.String),
    mayHaveWritten: MayHaveWritten,
  },
  message: (fields) => refusalMessage(inputInvalid)(fields).slice(0, 4096),
  recorded: () => "The tool's input did not match its schema; the problems are not recorded",
});
export type InputInvalid = typeof InputInvalid.Type;

/**
 * Statuses that report a temporary condition, so repeating the same request later may help. Other
 * server errors, such as 501 Not Implemented or 505 HTTP Version Not Supported, do not. A declared
 * error states no retry policy of its own, so its status decides.
 */
/** The ways the platform itself ends a call, each with its own tag; the same tag is on the call's row. */
export const PlatformStop = Schema.Struct({
  tag: Schema.Literals([
    "CpuLimitExceeded",
    "AppHostRestarted",
    "FirstResponseTimeout",
    "StoppedByPlatform",
    "NotStarted",
    "BegunElsewhere",
    "SubrequestBudget",
  ]),
  message: Schema.String,
  action: Schema.String,
  retryable: Schema.Boolean,
});
export type PlatformStop = typeof PlatformStop.Type;

const platformStopTitles: Record<PlatformStop["tag"], string> = {
  CpuLimitExceeded: "The app used more CPU than one call may",
  AppHostRestarted: "The app host restarted while the call was running",
  FirstResponseTimeout: "The app did not start answering in time",
  StoppedByPlatform: "The platform stopped the app's code before the call ended",
  NotStarted: "The call did not reach the app",
  BegunElsewhere: "The call had already begun when it was sent again",
  SubrequestBudget: "The app's copy was replaced before it ran out of outbound requests",
};

const temporaryStatus = (status: number) =>
  status === 408 ||
  status === 425 ||
  status === 429 ||
  status === 500 ||
  status === 502 ||
  status === 503 ||
  status === 504;

/**
 * App storage failures a later attempt may not meet: a timeout, a failure to complete, or the
 * cache being unavailable for the operation, such as when a concurrent load took over the lease to
 * publish its value. A cache request it cannot accept (`invalid`) or one over its limits
 * (`capacity`), and app data limits, fail the same way again.
 */
const temporaryStorage = ({ errorName, code }: AppFailure) =>
  errorName === "CacheError" &&
  (code === "timeout" || code === "storage" || code === "unavailable");

/**
 * How to read a GraphQL failure's message: the errors the server stated are its own words, which
 * Executor quotes but does not check.
 */
const graphqlServiceDetail =
  " The message quotes the errors the GraphQL server stated in its response, with the response path and extensions, such as a code, it gave for each. They are the server's words, which Executor does not check. When they name an argument, a field or a limit, correct the input or selection they name.";

/** The error name and code a failure reported, for copy. */
const failureName = ({ errorName, code }: AppFailure) =>
  `${errorName}${code === undefined ? "" : `, ${code}`}`;

/** The runtime's limit on one value crossing Workers RPC, on Cloudflare and in workerd alike. */
const workersRpcLimit = "32 MiB";
/**
 * A tool call failed once it reached the app, or its result was lost; its external effects may
 * already have occurred. Without `mayHaveWritten`, the call was a query, which only reads, or it
 * never reached the app, which `notSent` and the `NotStarted` stop say.
 */
export const ToolCallFailed = UserFacingError.define({
  tag: "ToolCallFailed",
  status: 502,
  fields: {
    app: AppId,
    version: VersionId,
    tool: ToolName,
    /**
     * Only the app's own bounded error message, or its MCP server's bounded JSON-RPC error, with
     * account secrets replaced.
     */
    reason: Schema.String,
    /** The error the app's API declared and returned, with its own status and recovery. */
    response: Schema.optional(ApiErrorResponse),
    /** The app's own error, or the app data failure, that stopped the operation. */
    failure: Schema.optional(AppFailure),
    /** The app's MCP server refused or failed the tool call, such as with a JSON-RPC error. */
    mcp: Schema.optional(McpFailure),
    /**
     * The failure's text matched the runtime's message for its limit on one value crossing Workers
     * RPC between the app's Worker and Executor. The text reaches the host through the app's
     * Worker, which can produce it, so the match is a likely cause, never a confirmed one.
     */
    rpcLimitMatched: Schema.optional(Schema.Literal(true)),
    /**
     * Repeating this call is safe: the exchange that failed never left the host (its connection to
     * the app runtime never formed), and either it was the call's only hand-off to the app's code,
     * or the app confirms the call only reads. A confirmed read repeated after a credential renewal
     * keeps it although its first run reached the app: that run only read. Never set together with
     * `mayHaveWritten`.
     */
    notSent: Schema.optional(Schema.Literal(true)),
    mayHaveWritten: MayHaveWritten,
    /** The platform, not the app, ended the call: the tag says how, and the call's row carries the same tag. */
    stopped: Schema.optional(PlatformStop),
  },
  recorded: ({ failure, mcp, response, rpcLimitMatched, notSent, stopped }) =>
    stopped !== undefined
      ? `The platform stopped the call: ${stopped.tag}`
      : notSent === true
        ? "The tool call was not sent: the app runtime could not be reached"
        : rpcLimitMatched === true
          ? "The tool's failure matched the Workers RPC size limit's message"
          : mcp !== undefined
            ? `The tool failed: ${recordedMcp(mcp)}`
            : failure !== undefined
              ? `The tool failed: ${recordedApp(failure)}`
              : response !== undefined
                ? "The tool failed after starting"
                : "The tool failed without further detail",
  presentation: callPresentation(
    ({ reason, response, failure, mcp, rpcLimitMatched, notSent, stopped }) => {
      if (stopped !== undefined)
        return {
          title: platformStopTitles[stopped.tag],
          description: `${stopped.message} ${stopped.action}`,
          recovery: { action: stopped.action, instructions: stopped.message },
          retryable: stopped.retryable,
        };
      if (notSent === true)
        return {
          title: "Tool call was not sent",
          description: reason,
          recovery: {
            action: "Try the call again.",
            instructions:
              "Executor could not open its connection to the app runtime, so it sent nothing of this call and the tool did not run. Repeating the call is safe. If it fails the same way again, the app runtime may have stopped; Executor's log records when it stops or is replaced.",
          },
          retryable: true,
        };
      if (mcp !== undefined) return mcpFailurePresentation(mcp);
      if (rpcLimitMatched === true)
        return {
          title: "Tool result may have been too large to transfer",
          description: `${reason} The failure looks like the runtime’s ${workersRpcLimit} limit on one value carried between the app’s Worker and Executor, which the tool’s result or arguments may have exceeded. The error reached Executor through the app’s Worker, so this is not confirmed.`,
          recovery: {
            action:
              "If the result could be that large, ask the tool for less, such as one page, fewer fields or a filter. Otherwise try once more.",
            instructions: `The failure matched the runtime’s message for its ${workersRpcLimit} limit on one value crossing Workers RPC; Executor sets no result limit of its own. App code can produce the same message, so the match is not confirmed. If the result or the arguments could exceed ${workersRpcLimit}, request a smaller result, for example by paging or selecting fields if the tool supports that, or split large arguments into several calls. Otherwise, for a read, one further attempt may help; if it fails the same way, ask for less.`,
          },
          retryable: true,
        };
      if (response !== undefined)
        return {
          title: "The app’s API returned an error",
          description: response.message,
          ...(response.recovery === undefined
            ? {
                recovery: {
                  action: "Read the API’s error to determine the next step.",
                  instructions: `An API the app calls returned an error its OpenAPI document declares (${response.code}, HTTP ${response.status}). Read its message to decide whether the input, the account's access or the API is at fault.${temporaryStatus(response.status) ? ` HTTP ${response.status} can be temporary: for a read, one later attempt may help.` : ""}`,
                },
              }
            : { recovery: response.recovery, declared: true as const }),
          retryable: temporaryStatus(response.status),
        };
      if (failure === undefined)
        return {
          title: "Tool failed",
          description: `${reason.endsWith(".") ? reason : `${reason}.`} No further failure detail is available.`,
          recovery: {
            action:
              "Try once more. If it fails again, inspect the available diagnostics or report the failure.",
            instructions:
              "No further failure detail is available, and this error does not establish whether the tool completed. For a read, one further attempt may help. If it fails again, inspect the available diagnostics or report the failure.",
          },
          retryable: true,
        };
      switch (failure.source) {
        case "service":
          if (openapiSourceFailure(failure))
            return {
              title: "The app could not download its OpenAPI document",
              description: reason,
              recovery: openapiSourceRecovery,
              retryable: false,
            };
          return {
            title: "The app’s service integration failed",
            description: reason,
            recovery: {
              action:
                "Read the reported error and check the corresponding request or configuration.",
              instructions: `The app’s service integration failed (${failureName(failure)}). The reported details do not establish whether the cause is the request, the service or Executor.${failure.errorName !== "OpenapiError" ? "" : failure.code === "invalid_definition" ? " The API's OpenAPI document describes this operation in a way Executor cannot use. Check the operation's definition in that document." : " The message names the API operation when it is known and, when a response arrived, its status, media type and length. When the API stated a message in a JSON 4xx response, it is quoted; those are the API's words, which Executor does not check, and no other part of the response is shown. Check the operation's parameters, the API's status, and whether its OpenAPI document declares this error."}${failure.errorName === "GraphqlError" ? graphqlServiceDetail : ""}`,
            },
            retryable: false,
          };
        case "storage":
          return temporaryStorage(failure)
            ? {
                title: "App storage did not complete the operation",
                description: reason,
                recovery: {
                  action:
                    "Retry once after a short wait. If it fails again, report that the app’s storage is failing.",
                  instructions: `The app's storage did not complete this operation (${failureName(failure)}), such as on a timeout, a temporary failure or a cache that was unavailable for it. For a read, a bounded retry may help. If the same failure repeats, the host may not provide the storage the app uses.`,
                },
                retryable: true,
              }
            : {
                title: "App storage rejected the operation",
                description: reason,
                recovery: {
                  action: "Change the operation to stay within the storage rule or limit it names.",
                  instructions: `The app's storage refused this operation (${failureName(failure)}): it breaks a schema or limit rule, so the same operation is expected to fail again. Correct the operation, such as the app's query, mutation or cache use, before another attempt.`,
                },
                retryable: false,
              };
        case "app":
          if (
            failure.errorName === unusableToolResult.errorName &&
            failure.message === unusableToolResult.message
          )
            return {
              title: "The tool did not return a usable result",
              description: reason,
              recovery: {
                action: "Correct what the tool’s code returns, then deploy the app again.",
                instructions:
                  "The tool ran, so any change it makes may already have happened. Another call runs it again and fails the same way until its code is fixed.",
              },
              forWrite: true,
              retryable: false,
            };
          return {
            title: "The app’s tool failed",
            description: reason,
            recovery: {
              action:
                "Read the error to determine whether input, app code, configuration or Executor needs attention.",
              instructions:
                "This error arose while running the app’s tool. Corrected input is a new call. For a read with an uncertain temporary cause, one further attempt may help.",
            },
            retryable: true,
          };
      }
    },
  ),
});
export type ToolCallFailed = typeof ToolCallFailed.Type;

/**
 * An MCP failure of an operation. A failure of the tools/call request fails the call; one before
 * a request reached the tool, such as a refused session, is reported like evaluation failures.
 */
export const operationMcpFailure = (
  identity: { app: AppId; version: VersionId; tool: ToolName },
  error: McpError,
) =>
  error.phase === "call"
    ? new ToolCallFailed({
        ...identity,
        reason: mcpFailurePresentation(mcpFailure(error)).description,
        mcp: mcpFailure(error),
      })
    : evaluationFailure(identity, error);

/**
 * The tool's approval policy denied the call before the tool's handler started. The decision is the
 * app's code's, so the copy says whose it was; it does not claim what the policy itself did.
 */
export const ToolBlocked = UserFacingError.define({
  tag: "ToolBlocked",
  status: 403,
  fields: { app: AppId, version: VersionId, tool: ToolName, mayHaveWritten: MayHaveWritten },
  presentation: callPresentation(({ tool }) => ({
    title: "Blocked by the app’s approval policy",
    description: `The approval policy in the app’s code denied this call to “${tool}”.`,
    recovery: {
      action:
        "Check what the app’s approval policy requires for this tool. If the call should be allowed, meet those requirements or, with the user’s agreement, change the policy and deploy it. Otherwise use a different tool.",
      instructions: `The approval policy that “${tool}” declares in the app’s code returned \`denied\` for this call. Do not retry the call unchanged. Tell the user which tool was blocked. Read the policy to see what it checks: its input, the app’s configuration, or the user’s access. If the call should be allowed and a requirement is unmet, meet it (for example, ask the user to enable the setting or grant the access) and call the tool again. Change the app’s source only when the policy itself is wrong and the user agrees: find the tool’s \`approval\` option, or the \`withApprovals\` policy over its router, return \`user-approval\` to ask the user or \`approved\` to run it, then deploy. Otherwise reach the goal with a different tool.`,
    },
  })),
  recorded: () => "The tool's approval policy blocked this call.",
});
export type ToolBlocked = typeof ToolBlocked.Type;

const toolApprovalRequired = ({ tool }: { readonly tool: ToolName }): RefusalCopy => ({
  message: `“${tool}” needs approval before it runs, and this request cannot present an approval prompt.`,
  title: "Approval required",
  description: `“${tool}” needs approval, and this request cannot present an approval prompt.`,
  recovery: {
    action: "Call the tool from a client that can ask the user for approval.",
    instructions: `The tool waits for approval before it starts, so “${tool}” did not run. Tell the user it needs their approval, and call it where Executor can ask them.`,
  },
});
/**
 * Adapter diagnostic for callers that cannot yet present a pending SDK approval request
 * (`approvalRequired`). The app's framework reports it before the tool's handler starts.
 */
export const ToolApprovalRequired = ApiError.define({
  tag: "ToolApprovalRequired",
  status: 409,
  fields: { app: AppId, version: VersionId, tool: ToolName, mayHaveWritten: MayHaveWritten },
  message: refusalMessage(toolApprovalRequired),
  recorded: () => "The tool needs approval, and this request cannot present an approval prompt.",
});
export type ToolApprovalRequired = typeof ToolApprovalRequired.Type;

const toolPolicyFailed = ({ tool }: { readonly tool: ToolName }): RefusalCopy => {
  const description = `The approval policy of “${tool}” failed before deciding.`;
  return {
    message: description,
    title: "Approval policy failed",
    description,
    recovery: {
      action: "Tell the user the app’s approval policy failed, so the tool did not start.",
      instructions: `The approval policy “${tool}” declares in the app’s code raised an error or returned an invalid decision. Corrected input may avoid it. Otherwise read the tool’s \`approval\` option, or the \`withApprovals\` policy over its router, and with the user’s agreement fix it and deploy. Never remove the policy to get past this error.`,
    },
  };
};
/**
 * The tool's approval policy could not decide, so the tool's handler did not start. Author failure
 * details remain private.
 */
export const ToolPolicyFailed = ApiError.define({
  tag: "ToolPolicyFailed",
  status: 500,
  fields: { app: AppId, version: VersionId, tool: ToolName, mayHaveWritten: MayHaveWritten },
  message: refusalMessage(toolPolicyFailed),
  recorded: () => "The tool's approval policy failed before deciding.",
});
export type ToolPolicyFailed = typeof ToolPolicyFailed.Type;

/**
 * Every error a failed tool call reports to its caller once the call reached the app's code,
 * including a failure of Executor's own storage after it. Each records `mayHaveWritten` for a call
 * that may have written, and presents it through `callPresentation`. A refusal the framework makes
 * before the tool's handler starts does not record it.
 */
export const CallFailure = Schema.Union([
  ToolCallFailed,
  AppProviderFailed,
  AppEvaluationFailed,
  ToolElicitationFailed,
  ToolNotFound,
  ToolKindMismatch,
  InputInvalid,
  ToolBlocked,
  ToolApprovalRequired,
  ToolPolicyFailed,
  StorageError,
  CredentialsError,
]);
export type CallFailure = typeof CallFailure.Type;

/** A product error's own presentation. */
const presented = ({
  title,
  description,
  recovery,
  retryable,
}: UserFacingError): ErrorPresentation => ({ title, description, recovery, retryable });

/**
 * A call failure as a surface that presents failures itself shows it, such as MCP or a dashboard:
 * the error's own presentation, or a refusal's. Both are composed by `callPresentation`, so a call
 * that may have written leads with Executor's instruction not to repeat it and no cause advises
 * another call.
 */
export const callFailurePresentation = (failure: CallFailure): ErrorPresentation =>
  Match.value(failure).pipe(
    Match.tagsExhaustive({
      ToolNotFound: refusalPresentation(toolNotFound),
      ToolKindMismatch: refusalPresentation(toolKindMismatch),
      InputInvalid: refusalPresentation(inputInvalid),
      ToolApprovalRequired: refusalPresentation(toolApprovalRequired),
      ToolPolicyFailed: refusalPresentation(toolPolicyFailed),
      ToolCallFailed: presented,
      AppProviderFailed: presented,
      AppEvaluationFailed: presented,
      ToolElicitationFailed: presented,
      ToolBlocked: presented,
      StorageError: presented,
      CredentialsError: presented,
    }),
  );

/**
 * The presentation of a failure whose call may have written, for a surface that otherwise shows
 * the failure with its own fixed copy, such as a dashboard; undefined for any other error.
 */
export const mayHaveWrittenFailure = (error: unknown): ErrorPresentation | undefined =>
  Schema.is(CallFailure)(error) && error.mayHaveWritten === true
    ? callFailurePresentation(error)
    : undefined;

/** A saved account identity; credentials are always resolved again on resume. */
export const InvocationAccount = Schema.Struct({
  id: AccountId,
  owner: OwnerId,
  provider: ProviderId,
  method: Schema.String,
});
/** One scope's account identities by requirement. */
const InvocationSlots = Schema.Record(
  Schema.String,
  Schema.Union([InvocationAccount, Schema.Array(InvocationAccount)]),
);
/** Reviewed call with decoded arguments, exact code version and account identities. */
export const ToolInvocationFields = Schema.Struct({
  app: AppId,
  owner: OwnerId,
  version: VersionId,
  tool: ToolName,
  /**
   * The caller's kind. Without one (a call that named none, or saved before calls named one),
   * resumption dispatches with the catalog's kind and treats the call as one that may write.
   */
  kind: Schema.optionalKey(ToolKind),
  input: Json,
  /**
   * The accounts by scope. `user` is absent for a call without a caller, which ran with the app's
   * accounts only.
   */
  accounts: Schema.Struct({
    app: InvocationSlots,
    user: Schema.optionalKey(InvocationSlots),
  }),
});
export const ToolInvocation = ToolInvocationFields.pipe(withLegacyKeys({ version: "deployment" }));
export type ToolInvocation = typeof ToolInvocation.Type;
/** Completed transport; toolError marks a framework-recognized semantic error. Value is unchanged. */
export const ToolCompleted = Schema.Struct({
  status: Schema.Literal("completed"),
  value: Json,
  toolError: Schema.optionalKey(Schema.Literal(true)),
});
/**
 * Pending call plus the MCP confirmation form the SDK builds from it, which shortens long arguments.
 * The SDK does not collect the response.
 */
export const ToolPending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: ApprovalRequestId,
  invocation: ToolInvocation,
  elicitation: ApprovalElicitation,
  expiresAt: Schema.Number,
});
/**
 * What an approval prompt says when the person already answered the tool's question. Prompts that
 * build their own text from the call show it too, so the person knows why they are asked again.
 */
export const approvalAfterAnswer =
  "You already answered this tool's question, and the answer is kept. It needs your approval before it goes on: while the question waited, its approval rules, its definition or its accounts changed, or could not be read.";
/** Public outcome of an initial call. */
export const ToolCallResult = Schema.Union([ToolCompleted, ToolPending]);
export type ToolCallResult = typeof ToolCallResult.Type;

/**
 * The failure a caller reports when it cannot present a pending call's approval prompt. The call
 * waits for the approval before its tool's handler starts, so the tool did not run.
 */
export const approvalRequired = (pending: Pick<typeof ToolPending.Type, "invocation">) => {
  const { invocation } = pending;
  const refused = new ToolApprovalRequired({
    app: invocation.app,
    version: invocation.version,
    tool: invocation.tool,
  });
  return isNewFormatFailure(pending) ? newFormatFailure(refused) : refused;
};
/** Every way a live call fails. A resumed call is the same call, so it fails the same ways. */
const toolCallErrors = [
  StorageError,
  CredentialsError,
  AppNotFound,
  AppNotDeployed,
  VersionNotFound,
  AppEvaluationFailed,
  AppProviderFailed,
  AccountNotFound,
  AccountRequired,
  AccountChoiceUnsupported,
  AccountSelectionInvalid,
  ToolNotFound,
  ToolKindMismatch,
  InputInvalid,
  ToolCallFailed,
  OAuthReconnectRequired,
  OAuthRenewalFailed,
  ToolBlocked,
  ToolApprovalRequired,
  ToolPolicyFailed,
  ToolElicitationFailed,
  RequestInvalid,
] as const;
/**
 * What resuming an approved call failed with, exactly as the live call would report it. Some of
 * these, such as an account that no longer resolves, fail before the tool's code is dispatched.
 */
export const ToolResumeFailure = Schema.Union(toolCallErrors);
export type ToolResumeFailure = typeof ToolResumeFailure.Type;
/** Only the consuming caller receives an execution result. Duplicates do not replay it. */
export const ToolResumeResult = Schema.Union([
  ToolCompleted,
  Schema.Struct({ status: Schema.Literal("denied"), requestId: ApprovalRequestId }),
  Schema.Struct({ status: Schema.Literal("cancelled"), requestId: ApprovalRequestId }),
  /**
   * Executor did not resume the saved call: the request expired, or Executor read the app,
   * version or accounts and they differ from the reviewed call.
   */
  Schema.Struct({
    status: Schema.Literal("failed"),
    requestId: ApprovalRequestId,
    reason: Schema.Literals(["expired", "context-changed"]),
  }),
  /** Resuming the approved call failed with the error a live call reports. */
  Schema.Struct({
    status: Schema.Literal("failed"),
    requestId: ApprovalRequestId,
    reason: Schema.Literal("execution-failed"),
    error: ToolResumeFailure,
    /**
     * `unconfirmed`: Executor's own storage failed, with `error`, while it read the current app,
     * version or accounts to compare with the reviewed call, so it did not resume the
     * call. Nothing shows that they changed. It is a field, not a reason: clients that predate it,
     * such as dashboards still open during a deploy, reject an unknown reason but ignore a field.
     */
    context: Schema.optionalKey(Schema.Literal("unconfirmed")),
  }),
  Schema.Struct({ status: Schema.Literal("already-consumed"), requestId: ApprovalRequestId }),
]);
export type ToolResumeResult = typeof ToolResumeResult.Type;
/**
 * A resume result as a client receives it. Servers always send a `ToolResumeResult`, but servers
 * from releases before `error` was added send `execution-failed` without it. A client can meet one:
 * an open dashboard tab outlives a rollback, and Cloud deploys its dashboard and API separately.
 * So this also accepts that member with neither `error` nor `context`; a supplied one must decode
 * as above.
 */
export const ToolResumeResultReceived = ToolResumeResult.mapMembers((members) => [
  ...members,
  Schema.Struct({
    status: Schema.Literal("failed"),
    requestId: ApprovalRequestId,
    reason: Schema.Literal("execution-failed"),
    error: Schema.optionalKey(Schema.Never),
    context: Schema.optionalKey(Schema.Never),
  }),
]);
export type ToolResumeResultReceived = typeof ToolResumeResultReceived.Type;
/**
 * A pending request a host reads to show the person the call it would resume. The arguments are the
 * saved invocation's. The issuer is the host's own record; the host refuses requests it did not issue.
 */
export const ToolApproval = Schema.Struct({
  invocation: ToolInvocation,
  expiresAt: Schema.Number,
  issuer: Schema.optional(ToolApprovalIssuer),
});
export type ToolApproval = typeof ToolApproval.Type;
/** Unknown request, a request outside an optional owner filter, or one issued to another flow. */
export class ToolApprovalNotFound extends Schema.TaggedError<ToolApprovalNotFound>()(
  "ToolApprovalNotFound",
  {
    requestId: ApprovalRequestId,
  },
  { httpApiStatus: 404 },
) {}
/** Shared operation inputs. Only list's HTTP limit is string-encoded. Resume accepts no replacement invocation. */
export const ToolInputs = {
  list: Schema.Struct({
    app: AppId,
    accounts: Schema.optional(AppAccounts),
    version: Schema.optional(VersionId),
    cursor: Schema.optional(Cursor),
    limit: Schema.optional(PageLimit),
  }),
  index: Schema.Struct({
    app: AppId,
    accounts: Schema.optional(AppAccounts),
    version: Schema.optional(VersionId),
  }),
  get: Schema.Struct({
    app: AppId,
    accounts: Schema.optional(AppAccounts),
    version: Schema.optional(VersionId),
    tool: ToolName,
  }),
  call: Schema.Struct({
    app: AppId,
    accounts: Schema.optional(AppAccounts),
    version: Schema.optional(VersionId),
    tool: ToolName,
    /**
     * "query" for tools the catalog marks readOnly, otherwise "mutation". Omitted, it is read from
     * the catalog; supplied and wrong, the call fails with ToolKindMismatch before anything runs.
     */
    kind: Schema.optional(ToolKind),
    input: Schema.optional(Json),
  }),
  pruneApprovals: Schema.Struct({ owner: Schema.optional(OwnerId) }),
  resume: Schema.Struct({
    requestId: ApprovalRequestId,
    response: ApprovalResponse,
    owner: Schema.optional(OwnerId),
  }),
};

/**
 * Calls return completion or a persisted approval request. Resume trusts the SDK caller's
 * elicitation response, pins the saved version and rejects changed account identities. Unknown
 * requests fail; repeated resumes report already-consumed while the marker is retained.
 */
export const ToolsGroup = HttpApiGroup.make("tools")
  .add(
    HttpApiEndpoint.get("list", "/v1/tools", {
      query: Schema.Struct({ ...ToolInputs.list.fields, accounts: AppAccountsQuery }).pipe(
        withLegacyKeys({ version: "deployment" }),
      ),
      success: ToolPage,
      error: [
        StorageError,
        CredentialsError,
        AppNotFound,
        AppNotDeployed,
        VersionNotFound,
        AppEvaluationFailed,
        ToolListingTimedOut,
        ToolListingBusy,
        AppProviderFailed,
        AccountNotFound,
        AccountRequired,
        AccountChoiceUnsupported,
        AccountSelectionInvalid,
        OAuthReconnectRequired,
        OAuthRenewalFailed,
      ],
    }).annotate(
      OpenApi.Description,
      "Inspect an app current tools. Returns the active version and a cursor for the next page.",
    ),
  )
  .add(
    HttpApiEndpoint.get("index", "/v1/tools/index", {
      query: Schema.Struct({ ...ToolInputs.index.fields, accounts: AppAccountsQuery }).pipe(
        withLegacyKeys({ version: "deployment" }),
      ),
      success: ToolIndex,
      error: [
        StorageError,
        CredentialsError,
        AppNotFound,
        AppNotDeployed,
        VersionNotFound,
        AppEvaluationFailed,
        ToolListingTimedOut,
        ToolListingBusy,
        AppProviderFailed,
        AccountNotFound,
        AccountRequired,
        AccountChoiceUnsupported,
        AccountSelectionInvalid,
        OAuthReconnectRequired,
        OAuthRenewalFailed,
      ],
    }).annotate(
      OpenApi.Description,
      "List an app's current tools without their schemas. Read one tool's schemas with get.",
    ),
  )
  .add(
    HttpApiEndpoint.get("get", "/v1/tools/get", {
      query: Schema.Struct({ ...ToolInputs.get.fields, accounts: AppAccountsQuery }).pipe(
        withLegacyKeys({ version: "deployment" }),
      ),
      success: Tool,
      error: [
        StorageError,
        CredentialsError,
        AppNotFound,
        AppNotDeployed,
        VersionNotFound,
        AppEvaluationFailed,
        ToolListingTimedOut,
        ToolListingBusy,
        AppProviderFailed,
        AccountNotFound,
        AccountRequired,
        AccountChoiceUnsupported,
        AccountSelectionInvalid,
        OAuthReconnectRequired,
        OAuthRenewalFailed,
        ToolNotFound,
      ],
    }).annotate(
      OpenApi.Description,
      "Describe one of an app's current tools, including its schemas.",
    ),
  )
  .add(
    HttpApiEndpoint.post("call", "/v1/tools/call", {
      payload: ToolInputs.call.pipe(withLegacyKeys({ version: "deployment" })),
      success: ToolCallResult,
      error: toolCallErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("resume", "/v1/tools/resume", {
      payload: ToolInputs.resume,
      success: ToolResumeResult,
      error: [StorageError, CredentialsError, ToolApprovalNotFound, RequestInvalid],
    }),
  )
  .add(
    HttpApiEndpoint.post("pruneApprovals", "/v1/tools/approvals/prune", {
      payload: ToolInputs.pruneApprovals,
      success: Schema.Void,
      error: [StorageError, RequestInvalid],
    }),
  );
