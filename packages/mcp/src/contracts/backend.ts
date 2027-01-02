import type { McpAppAccounts, McpTargetInput } from "./targets.ts";
import type {
  App,
  AppAccounts,
  Executor,
  ToolCallResult,
  ToolPending,
  ToolResumeResult,
  ToolPage,
  SearchableTools,
  ToolSearchPage,
  ToolInvocationOptions,
  ToolListOptions,
  CatalogReadOptions,
  ElicitationFailed,
  AppSkillBundle,
  AppSkillCatalog,
  AppSkillDocument,
  ChooseSkillPage,
  AppId,
  EventCallbackFailed,
  EventDefinitionChanged,
  EventNotFound,
  EventSubscription,
  EventSubscriptionGrant,
  EventSubscriptionInvalid,
  EventSubscriptionKey,
  EventsUnavailable,
  SubscribeEvent,
  Tool,
  VersionId,
} from "@executor-js/sdk/core";
import type { ElicitationHandler, ElicitationResponse } from "apps/contracts";
import { Context, Schema, type Effect } from "effect";
import type { McpCallAudience } from "./mcp-apps.ts";

export interface PerTool {
  readonly perTool?: true | undefined;
}

export interface AppOnly {
  readonly appOnly?: true | undefined;
}

export interface NamedToolsOptions {
  readonly names?: ReadonlyArray<string> | undefined;
}

export interface NamedOnly {
  readonly namedOnly?: true | undefined;
}

export interface ToolsWithheld {
  readonly withheld?: true | undefined;
}

export interface SkillsUnavailable {
  readonly unavailable?:
    | { readonly reason: string; readonly retryable?: boolean | undefined }
    | undefined;
}

export interface SkillBundleOptions extends CatalogReadOptions {
  readonly listedTogether?: ReadonlyArray<AppId>;
}
import type { ElicitationRequestId } from "./interactions.ts";

export type McpEventKey = Omit<EventSubscriptionKey, "principal">;

export interface AppEventType {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly filters: Readonly<Record<string, unknown>>;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type McpEventTarget =
  | { readonly app: AppId; readonly event: string | null }
  | { readonly app: null; readonly event: null };

export type McpEventError =
  | EventNotFound
  | EventDefinitionChanged
  | EventSubscriptionInvalid
  | EventCallbackFailed
  | EventsUnavailable;

export interface NativeTool {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>> | undefined;
  readonly readOnly: boolean;
  readonly ui: {
    readonly resourceUri: string;
    readonly visibility?: ReadonlyArray<"model" | "app"> | undefined;
  };
}

export interface NativeApp {
  readonly app: string;
  readonly slug: string;
  readonly version: string;
  readonly tools: ReadonlyArray<NativeTool>;
}

export interface NativePage {
  readonly uri: string;
  readonly mimeType?: string | undefined;
  readonly text?: string | undefined;
  readonly blob?: string | undefined;
  readonly _meta?: Readonly<Record<string, unknown>> | undefined;
}

export type NativePageMissing =
  | "not-found"
  | "app-error"
  | "unreadable"
  | "timed-out"
  | "unreachable";

export type NativePageRead =
  | { readonly contents: ReadonlyArray<NativePage> }
  | { readonly missing: NativePageMissing };

export const nativePageNotFound: NativePageRead = { missing: "not-found" };

export type NativeObject = Readonly<Record<string, unknown>>;

export interface NativeListing {
  readonly app: string;
  readonly slug: string;
  readonly items: ReadonlyArray<NativeObject>;
}

export type NativeAnswer =
  | { readonly result: NativeObject }
  | { readonly error: { readonly code: number; readonly message: string } };

export interface NativeApps<E extends Error> {
  readonly declared: Effect.Effect<ReadonlyArray<NativeApp>, E>;
  readonly visible: Effect.Effect<ReadonlySet<string>, E>;
  readonly readPage: (input: {
    readonly slug: string;
    readonly uri: string;
  }) => Effect.Effect<NativePageRead, E>;
  readonly served: Effect.Effect<ReadonlyArray<{ readonly app: string; readonly slug: string }>, E>;
  readonly resources: Effect.Effect<ReadonlyArray<NativeListing>, E>;
  readonly resourceTemplates: Effect.Effect<ReadonlyArray<NativeListing>, E>;
  readonly prompts: Effect.Effect<ReadonlyArray<NativeListing>, E>;
  readonly readResource: (input: {
    readonly slug: string;
    readonly uri: string;
  }) => Effect.Effect<NativeAnswer | undefined, E>;
  readonly getPrompt: (input: {
    readonly slug: string;
    readonly name: string;
    readonly arguments?: Readonly<Record<string, string>> | undefined;
  }) => Effect.Effect<NativeAnswer | undefined, E>;
  readonly complete: (input: {
    readonly slug: string;
    readonly name: string;
    readonly argument: { readonly name: string; readonly value: string };
    readonly context?: { readonly arguments?: Readonly<Record<string, string>> } | undefined;
  }) => Effect.Effect<NativeAnswer | undefined, E>;
}

export interface McpBackend<E extends Error> {
  readonly nativeApps?: NativeApps<E> | undefined;
  readonly listSkills: (
    input: Parameters<Executor["skills"]["list"]>[0],
    options?: CatalogReadOptions,
  ) => Effect.Effect<AppSkillCatalog & SkillsUnavailable, E>;
  readonly bundleSkills: (
    input: Parameters<Executor["skills"]["bundle"]>[0],
    options?: SkillBundleOptions,
  ) => Effect.Effect<AppSkillBundle, E>;
  readonly readSkill: (
    input: Parameters<Executor["skills"]["read"]>[0],
  ) => Effect.Effect<AppSkillDocument, E>;
  readonly openSkill: (
    input: Parameters<Executor["skills"]["open"]>[0],
    choose: ChooseSkillPage,
  ) => Effect.Effect<AppSkillDocument | undefined, E>;
  readonly authorizeElicitation: (
    input: Pick<Parameters<Executor["tools"]["call"]>[0], "app" | "tool" | "accounts">,
  ) => Effect.Effect<void, ElicitationFailed>;
  readonly listApps: (
    input?: Pick<NonNullable<Parameters<Executor["apps"]["list"]>[0]>, "ids"> & {
      readonly toolsOnly?: boolean;
    },
  ) => Effect.Effect<ReadonlyArray<Pick<App, "id" | "name" | "slug" | "activeVersion">>, E>;
  readonly listAccounts: (
    input: McpTargetInput & { readonly accessCheckedNext?: boolean | undefined },
  ) => Effect.Effect<McpAppAccounts, E>;
  readonly listTools: (
    input: Parameters<Executor["tools"]["list"]>[0],
    options?: ToolListOptions & NamedToolsOptions,
  ) => Effect.Effect<ToolPage & NamedOnly & ToolsWithheld, E>;
  readonly searchableTools: (
    input: Parameters<Executor["tools"]["searchable"]>[0],
    options?: ToolListOptions,
  ) => Effect.Effect<SearchableTools, E>;
  readonly searchTools: (
    input: Parameters<Executor["tools"]["search"]>[0],
  ) => Effect.Effect<ToolSearchPage, E>;
  readonly eventDefinitions?: () => Effect.Effect<ReadonlyArray<AppEventType>, E>;
  readonly describeTool?: (input: {
    readonly app: AppId;
    readonly version: VersionId;
    readonly tool: string;
  }) => Effect.Effect<Tool | undefined, E>;
  readonly callTool: (
    input: Parameters<Executor["tools"]["call"]>[0],
    options?: ToolInvocationOptions,
  ) => Effect.Effect<ToolCallResult, E>;
  readonly findEventSubscription: (key: McpEventKey) => Effect.Effect<EventSubscription | null, E>;
  readonly subscribeEvent: (
    input: Omit<SubscribeEvent, "key" | "subject" | "target"> & {
      readonly key: McpEventKey;
      readonly target: McpEventTarget;
    },
  ) => Effect.Effect<EventSubscriptionGrant, E | McpEventError>;
  readonly unsubscribeEvent: (input: {
    readonly app: AppId | null;
    readonly key: McpEventKey;
  }) => Effect.Effect<void, E>;
  readonly acceptsUnlistedTools?: (app: AppId) => Effect.Effect<boolean>;
  readonly hostPicksAccounts?: (app: AppId) => Effect.Effect<boolean>;
  readonly resolvesCallAccounts?: (app: AppId) => Effect.Effect<boolean>;
  readonly hintAppBySlug?: (
    slug: string,
  ) => Effect.Effect<Pick<App, "id" | "name" | "slug" | "activeVersion"> | undefined>;
  readonly resumeLostQuestion?: (
    caller: string,
    requestId: typeof ElicitationRequestId.Type,
  ) => Effect.Effect<LostQuestion | undefined, E>;
  readonly resumeInvocation: (
    request: typeof ToolPending.Type,
    response: Parameters<Executor["tools"]["resume"]>[0]["response"],
    options?: ToolInvocationOptions,
  ) => Effect.Effect<ToolResumeResult | typeof ToolPending.Type, E>;
}

export type McpCallOrigin = "call" | "calls" | "execute";

export type McpApprovalMode = "ask" | "client" | "executor";

export interface McpCall {
  readonly caller: string;
  readonly approval: McpApprovalMode;
  readonly origin: McpCallOrigin;
  readonly audience: McpCallAudience;
  readonly path: string;
  readonly stopping: () => boolean;
  readonly insist: (requestId: string) => void;
  readonly askedWith: (requestId: string, accounts: string) => void;
  readonly ask: (
    requestId: typeof ElicitationRequestId.Type,
    form: Parameters<ElicitationHandler>[0],
    signal: AbortSignal,
  ) => ReturnType<ElicitationHandler>;
}

export const CurrentMcpCall = Context.Reference<McpCall | undefined>("executor/mcp/CurrentCall", {
  defaultValue: () => undefined,
});

export const AcceptedAutomatically = Context.Reference<boolean>(
  "executor/mcp/AcceptedAutomatically",
  { defaultValue: () => false },
);

export const ToolAsked = Context.Reference<(readOnly: boolean) => void>("executor/mcp/ToolAsked", {
  defaultValue: () => () => {},
});

export const CurrentCallerSession = Context.Reference<string | undefined>(
  "executor/mcp/CurrentCallerSession",
  { defaultValue: () => undefined },
);

export type LostQuestion =
  | { readonly status: "expired" }
  | { readonly status: "program-lost"; readonly origin: McpCallOrigin }
  | {
      readonly status: "call";
      readonly path: string;
      readonly call: Pick<Parameters<Executor["tools"]["call"]>[0], "app" | "tool" | "input">;
      readonly readOnly: boolean;
      readonly form: Parameters<ElicitationHandler>[0];
      readonly answer: (
        response: ElicitationResponse,
        options?: ToolInvocationOptions,
      ) => Effect.Effect<ToolCallResult, Error>;
    };

export const ExpectedAppSlug = Context.Reference<string | undefined>(
  "executor/mcp/ExpectedAppSlug",
  { defaultValue: () => undefined },
);

export class SlugHintStale extends Schema.TaggedError<SlugHintStale>()("SlugHintStale", {
  slug: Schema.String,
}) {}

export const CurrentMcpExecution = Context.Reference<string | undefined>(
  "executor/mcp/CurrentExecution",
  { defaultValue: () => undefined },
);

export interface UsedAccounts {
  readonly accounts: AppAccounts;
  readonly pinned: boolean;
}

export const CurrentUsedAccounts = Context.Reference<Map<AppId, UsedAccounts> | undefined>(
  "executor/mcp/CurrentUsedAccounts",
  { defaultValue: () => undefined },
);

export const AskedAccounts = Context.Reference<string | undefined>("executor/mcp/AskedAccounts", {
  defaultValue: () => undefined,
});

export const ToolCallRecorded = Context.Reference<((reference: string) => void) | undefined>(
  "executor/mcp/ToolCallRecorded",
  { defaultValue: () => undefined },
);
