import { Clock, Deferred, Duration, Effect, Option, Schedule, Schema } from "effect";
import {
  AnswerLost,
  AppHostFailed,
  AppHostUnanswered,
  NOT_RUN_HEADER,
  PlatformStopped,
  platformStops,
} from "../contracts/host-api.ts";
import { McpClient, McpClientError, McpProtocol, McpSchema } from "effect/ai";
import { hostHttpClient } from "./host-fetch.ts";
import { HttpClient } from "effect/http";
import { executorClientExtensions, visibleToModel } from "@executor-js/mcp";
import { SqlClient } from "effect/sql";
import {
  AppId,
  BuildId,
  StorageError,
  AppHostUnavailable,
  ToolName,
  VersionBuildFailed,
  unportablePath,
  VersionId,
  builtPageSourcePrefix,
  inlineBytes,
  toolSearchIndex,
  toolSearchIndexAt,
  type App,
  type AppCodeId,
  type AppAccounts,
  type OwnerId,
  type DeployedApp,
  type SourceFiles,
  type ToolSearchListing,
  type VersionMetadata,
  NEW_FORMAT_MAJOR,
  appsMajorOfSource,
  isNewFormatMajor,
  compiledFileFailure,
  failedBeforeSaving,
  versionBuildFailed,
} from "@executor-js/sdk/core";
import type {
  AppDescription,
  CallerIdentity,
  StartFailure,
} from "../../../apps-next/src/contract.ts";
import type { AppsHost, CallSource } from "./host-process.ts";
import {
  PREBUILT_DIRECTORY,
  PageBuildFailed,
  PageBuilder,
  buildPage,
  describeBuiltPage,
  hasPage,
  pageFileOf,
  type BuiltPage,
  type PageFile,
  type PageSource,
} from "./page-build.ts";
import {
  hasPublicPage,
  readsForReferences,
  unsharedReferences,
  unsharedReferencesMessage,
  type PageStore,
} from "./page-serve.ts";
import { takesBuiltInBuild } from "../contracts/page-route.ts";
import type { PublicRateLimit } from "./rate-limit.ts";
import type { VersionStore } from "./version-store.ts";
import { AppsHostUnavailable } from "../contracts/errors.ts";
import {
  appLoadLimit,
  defaultHostLimits,
  defaultMemberListLimits,
  type HostLimits,
  type MemberListLimits,
} from "../contracts/limits.ts";
import { unknownMigrationsMessage, type RecordsHealth } from "../contracts/host-api.ts";
import { migratedWithoutAnswer, unfinishedLoad } from "../contracts/deploy-texts.ts";
import { memberListText, storedToolOf } from "./member-list.ts";
import { unlistedPorts } from "./host-ports.ts";
import { privateAddressWarnings } from "./private-addresses.ts";
import { scheduledJobWarnings, type DeployWarning } from "./job-cadence.ts";
import { packagedSkills } from "./packaged-skills.ts";
import { refusedSkillMessages } from "./refused-skills.ts";
import { unrunResponses } from "./unrun-responses.ts";
export type { DeployWarning } from "./job-cadence.ts";
import {
  readActive,
  readActiveIds,
  readActiveIdsOwnedBy,
  readListedTool,
  readListedTools,
  readPageTools,
  readSkills,
  type ActiveId,
  type PageTools,
  liveBuilds,
  markFailed,
  readPending,
  readRemoving,
  AppRemoving,
  FormatTaken,
  claimApproval,
  declaresNone,
  readApproval,
  readSettingsChange,
  claimQuestion,
  readQuestion,
  recordQuestion,
  type StoredQuestion,
  claimRefresh,
  claimMemberRefresh,
  markPerMember,
  readMemberList,
  readMemberTool,
  memberLinks,
  touchMemberList,
  evictMemberLists,
  listContentsExist,
  unmarkPerMember,
  writeMemberList,
  recordApproval,
  type StoredApproval,
  recordActivation,
  recordListing,
  recordServesByMember,
  recordSettingsChange,
  recordPending,
  retainPageBuilds,
  type ActiveDeployment,
  type UnavailablePart,
  type McpTool,
  type Serves,
  type StoredSkill,
  storeIcons,
} from "./storage.ts";
import { type AfterAnswer, makeRefreshLine, refreshLineLimits } from "./refresh-line.ts";
import { makeRelistTurns, type RelistTurnLimits } from "./relist-turns.ts";
import {
  droppedIconFields,
  keptIcons,
  type AppIconEntry,
  type ListedIcon,
  type ListedToolIcons,
} from "./icons.ts";

type ToolSearchStore = Parameters<typeof toolSearchIndex>[0];

export { NEW_FORMAT_MAJOR };

export const REFRESH_EVERY_MS = 60_000;
const FRESHENED_AT_ONCE = 4;
// external: a 2026-07-28 MCP server answers tools/list with ttlMs 0 unless its author sets a cache hint, and earlier revisions send none; both mean no hint, not an already stale listing.
export const LISTING_FRESH_FOR_MS = 5 * 60_000;
const listingFreshForMs = (ttlMs: number | null) =>
  ttlMs !== null && ttlMs > 0 ? ttlMs : LISTING_FRESH_FOR_MS;
const memberListedTools = 50_000;
const memberListedPages = 1_000;
const memberListedBytes = 32 * 1024 * 1024;

const UNAVAILABLE_META = "io.executor/unavailable";
const partMarker = (tool: { readonly _meta?: unknown }) =>
  recordOf(recordOf(tool._meta)?.[UNAVAILABLE_META]);
const unavailableOf = (
  listed: ReadonlyArray<{ readonly _meta?: unknown; readonly description?: string | undefined }>,
): ReadonlyArray<UnavailablePart> | null => {
  const parts = listed.flatMap((tool) => {
    const marker = partMarker(tool);
    return marker === undefined
      ? []
      : [
          {
            prefix: typeof marker.prefix === "string" ? marker.prefix : null,
            kind: typeof marker.kind === "string" ? marker.kind : "failed",
            message: tool.description ?? "",
          },
        ];
  });
  return parts.length === 0 ? null : parts;
};
const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const bodyText = (body: RequestInit["body"]): string | undefined =>
  typeof body === "string"
    ? body
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? new TextDecoder().decode(body)
      : undefined;

const messageOf = (body: RequestInit["body"]): Record<string, unknown> | undefined => {
  const text = bodyText(body);
  return text === undefined ? undefined : recordOf(parsedJson(text));
};

const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const PROTOCOL_VERSION = "2026-07-28";
const CLIENT_INFO = { name: "executor", version: "1.0.0" } as const;

const extendedMessage = (
  message: Record<string, unknown>,
  extra: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> => {
  const params = recordOf(message.params) ?? {};
  const applied = message.method === "tools/call" && extra !== undefined ? extra : undefined;
  const merged = applied === undefined ? params : { ...params, ...applied };
  const meta: Record<string, unknown> = { ...recordOf(params._meta) };
  if (applied !== undefined)
    for (const [key, value] of Object.entries(recordOf(applied._meta) ?? {}))
      meta[key] = { ...recordOf(meta[key]), ...recordOf(value) };
  const capabilities = recordOf(meta[CLIENT_CAPABILITIES]) ?? {};
  return {
    ...message,
    params: {
      ...merged,
      _meta: {
        "io.modelcontextprotocol/protocolVersion":
          meta["io.modelcontextprotocol/protocolVersion"] ?? PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo":
          meta["io.modelcontextprotocol/clientInfo"] ?? CLIENT_INFO,
        ...meta,
        [CLIENT_CAPABILITIES]: {
          ...capabilities,
          extensions: { ...recordOf(capabilities.extensions), ...executorClientExtensions },
        },
      },
    },
  };
};

type WatchedFetch = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
  message?: Record<string, unknown>,
) => Promise<Response>;

const withExecutorExtensions =
  (send: WatchedFetch, extra?: Readonly<Record<string, unknown>>): typeof globalThis.fetch =>
  (input, init) => {
    const message = messageOf(init?.body);
    if (message === undefined || typeof message.method !== "string") return send(input, init);
    const changed = extendedMessage(message, extra);
    return send(input, { ...init, body: JSON.stringify(changed) }, changed);
  };

const MCP_PENDING_TEXT_LIMIT = 4 * 1024 * 1024;

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const mcpMessages = (type: string) => {
  const events = type.includes("text/event-stream");
  let pending = "";
  let overflowed = false;
  const ofEvent = (event: string) => {
    const data = event
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    return data === "" ? [] : [parsedJson(data)].filter((message) => message !== undefined);
  };
  return {
    overflowed: () => overflowed,
    push: (text: string): ReadonlyArray<unknown> => {
      if (overflowed) return [];
      pending += text;
      const complete = events ? pending.split(/\r?\n\r?\n/u) : [];
      if (events) pending = complete.pop() ?? "";
      if (pending.length > MCP_PENDING_TEXT_LIMIT) {
        overflowed = true;
        pending = "";
      }
      return complete.flatMap(ofEvent);
    },
    end: (): ReadonlyArray<unknown> => {
      if (overflowed) return [];
      const rest = pending;
      pending = "";
      if (events) return ofEvent(rest);
      const parsed = parsedJson(rest);
      return parsed === undefined ? [] : Array.isArray(parsed) ? parsed : [parsed];
    },
  };
};

export const appRemovingMessage =
  "This app is being deleted, so it can't be deployed or changed any more.";

const neverRecorded = Schema.is(Schema.Union([FormatTaken, AppRemoving]));

export const formatTakenMessage =
  "This app's active version is in today's app format, so a version built with apps 2 or later cannot replace it. Create a new app for the new format: changing an app's format in place is not supported yet.";

export class ListingFailed extends Schema.TaggedError<ListingFailed>()("ListingFailed", {
  message: Schema.String,
}) {}

export class MemberListTooLarge extends Schema.TaggedError<MemberListTooLarge>()(
  "MemberListTooLarge",
  {
    tools: Schema.Number,
    listed: Schema.Number,
    bytes: Schema.Number,
    toolsPerList: Schema.Number,
    bytesPerList: Schema.Number,
  },
) {}

export const appsMajor = (files: SourceFiles): number | undefined => appsMajorOfSource(files);

export const isNewFormat = (files: SourceFiles) => isNewFormatMajor(appsMajor(files));

export const noAccounts: AppAccounts = { app: {}, user: {} };

const textFiles = (files: ReadonlyArray<SourceFiles[number]>) =>
  Object.fromEntries(
    files.flatMap((file) =>
      "content" in file && !("encoding" in file) && !file.path.startsWith(builtPageSourcePrefix)
        ? [[file.path, file.content] as const]
        : [],
    ),
  );

export type SourceBlob = (code: AppCodeId, object: string) => Effect.Effect<Uint8Array, unknown>;

const pageSourceOf = (
  code: AppCodeId,
  files: ReadonlyArray<SourceFiles[number]>,
  blob: SourceBlob | undefined,
) =>
  Effect.gen(function* () {
    const source: Record<string, string | Uint8Array> = {};
    for (const file of files) {
      if (!("object" in file)) {
        source[file.path] = "encoding" in file ? inlineBytes(file) : file.content;
        continue;
      }
      if (blob === undefined)
        return yield* new PageBuildFailed({
          stage: "source",
          message: `${file.path} is kept in the app's Git repository, and this Executor cannot read it for the page.`,
        });
      source[file.path] = yield* blob(code, file.object).pipe(
        Effect.mapError(
          () =>
            new PageBuildFailed({
              stage: "source",
              message: `${file.path} could not be read from the app's Git repository.`,
            }),
        ),
      );
    }
    return source as PageSource;
  });

const pageFilesUnder = (
  code: AppCodeId,
  files: ReadonlyArray<SourceFiles[number]>,
  blob: SourceBlob | undefined,
  directory: string,
) =>
  files.map((file): PageFile => {
    const path = file.path.slice(directory.length);
    if (!("object" in file))
      return pageFileOf(
        path,
        "encoding" in file ? inlineBytes(file) : new TextEncoder().encode(file.content),
      );
    return {
      path,
      size: file.size,
      read:
        blob === undefined
          ? Effect.fail(
              new PageBuildFailed({
                stage: "source",
                message: `${file.path} is kept in the app's Git repository, and this Executor cannot read it for the page.`,
              }),
            )
          : blob(code, file.object).pipe(
              Effect.mapError(
                () =>
                  new PageBuildFailed({
                    stage: "source",
                    message: `${file.path} could not be read from the app's Git repository.`,
                  }),
              ),
            ),
    };
  });

const prebuiltFromSource = (code: AppCodeId, files: SourceFiles, blob: SourceBlob | undefined) => {
  const built = files.filter((file) => file.path.startsWith(PREBUILT_DIRECTORY));
  if (built.length === 0) return undefined;
  return describeBuiltPage(
    pageFilesUnder(code, built, blob, PREBUILT_DIRECTORY),
    Object.fromEntries(
      files.filter((file) => file.path.startsWith("ui/")).map((file) => [file.path, ""] as const),
    ),
    { builtBy: "prebuilt", installMs: 0, buildMs: 0 },
  );
};

const builtInPublicFiles = (code: AppCodeId, files: SourceFiles, blob: SourceBlob | undefined) =>
  pageFilesUnder(
    code,
    files.filter(
      (file) => file.path.startsWith("ui/public/") && ("encoding" in file || "object" in file),
    ),
    blob,
    "ui/public/",
  );

const pageStage = {
  source: "source",
  install: "dependencies",
  build: "compile",
  output: "compile",
} as const;

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ message: Schema.String })),
);

const refusalOf = async (response: Response) => {
  const text = await response.text().catch(() => "");
  const { message } = Option.getOrElse(decodeRefusal(text), () => ({ message: text }));
  return message === "" ? `The app host refused the call (HTTP ${response.status}).` : message;
};

interface Watched {
  readonly fetch: typeof globalThis.fetch;
  readonly seen: { stop?: PlatformStopped | AppHostFailed; lost?: AnswerLost };
  readonly closingAnswers: ReadonlyArray<{
    readonly invocation: string;
    readonly outcome: "ok" | "tool_error";
    readonly status: number;
    readonly durationMs: number;
  }>;
}

export interface ControlPlane {
  readonly host: Effect.Effect<AppsHost, StorageError>;
  readonly active: (app: string) => Effect.Effect<ActiveDeployment | undefined, StorageError>;
  readonly activeAll: Effect.Effect<ReadonlyArray<ActiveDeployment>, StorageError>;
  readonly activeFor: (
    apps: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ActiveDeployment>, StorageError>;
  readonly activeIdsFor: (
    apps: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ActiveId>, StorageError>;
  readonly activeIdsOwnedBy: (
    owner: string,
  ) => Effect.Effect<ReadonlyArray<ActiveId>, StorageError>;
  readonly tools: (
    deployment: ActiveDeployment,
    names?: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<McpTool>, StorageError>;
  readonly tool: (
    deployment: ActiveDeployment,
    name: string,
  ) => Effect.Effect<McpTool | undefined, StorageError>;
  readonly skills: (
    deployment: ActiveDeployment,
  ) => Effect.Effect<ReadonlyArray<StoredSkill> | undefined, StorageError>;
  readonly pageTools: (
    apps: ReadonlyArray<string> | "all",
  ) => Effect.Effect<ReadonlyArray<PageTools>, StorageError>;
  readonly deploy: (input: {
    readonly app: App;
    readonly files: SourceFiles;
    readonly commit: string | null;
  }) => Effect.Effect<
    {
      readonly app: DeployedApp;
      readonly version: VersionMetadata;
      readonly warnings?: ReadonlyArray<DeployWarning>;
      readonly accountHooks?: { readonly onLink: number; readonly onUnlink: number };
    },
    VersionBuildFailed | StorageError | AppHostUnavailable
  >;
  readonly freshenEachLater: (known: ReadonlyArray<ActiveDeployment>) => Effect.Effect<void>;
  readonly settingsChanged: (
    app: string,
  ) => Effect.Effect<void, AppsHostUnavailable | StorageError>;
  readonly remove: (app: string) => Effect.Effect<boolean | undefined, StorageError>;
  readonly removing: (
    apps: ReadonlyArray<string> | "all",
  ) => Effect.Effect<ReadonlyArray<string>, StorageError>;
  readonly swept: Effect.Effect<void>;
  readonly forgetPages: (app: string) => Effect.Effect<void, StorageError>;
  readonly reconcile: (app: string | "all") => Effect.Effect<void, StorageError>;
  readonly freshen: (app: string, alreadyRead?: ActiveDeployment) => Effect.Effect<boolean>;
  readonly freshenLater: (app: string, known?: ActiveDeployment) => Effect.Effect<void>;
  readonly freshenInTurn: (app: string, known: ActiveDeployment) => Effect.Effect<void>;
  readonly relist: (app: string) => Effect.Effect<ActiveDeployment | undefined, ListingFailed>;
  readonly memberList: (
    deployment: ActiveDeployment,
    caller: CallerIdentity,
    refresh?: "in turn",
  ) => Effect.Effect<MemberList, ListingFailed | MemberListTooLarge | StorageError>;
  readonly memberTool: (
    deployment: ActiveDeployment,
    caller: CallerIdentity,
    name: string,
  ) => Effect.Effect<McpTool | undefined, StorageError>;
  readonly links: (
    app: string,
    user: string,
  ) => Effect.Effect<Effect.Success<ReturnType<typeof memberLinks>>, StorageError>;
  readonly callTool: (
    app: string,
    path: string,
    identity: CallerIdentity | undefined,
    call: {
      readonly name: string;
      readonly description?: string | undefined;
      readonly inputSchema: unknown;
      readonly arguments: unknown;
    },
    observe?: (message: unknown) => void,
    extra?: Readonly<Record<string, unknown>>,
    source?: CallSource,
  ) => Effect.Effect<
    ToolCallAnswer,
    McpClientError.McpClientError | StorageError | PlatformStopped | AppHostFailed | AnswerLost
  >;
  readonly commandHint: NonNullable<AppsHost["commandHint"]>;
  readonly approvals: {
    readonly record: (
      row: Parameters<typeof recordApproval>[0],
    ) => Effect.Effect<void, StorageError>;
    readonly claim: (id: string) => Effect.Effect<StoredApproval | undefined, StorageError>;
    readonly read: (id: string) => Effect.Effect<StoredApproval | undefined, StorageError>;
  };
  readonly questions: {
    readonly record: (
      row: Parameters<typeof recordQuestion>[0],
    ) => Effect.Effect<void, StorageError>;
    readonly read: (id: string) => Effect.Effect<StoredQuestion | undefined, StorageError>;
    readonly claim: (id: string) => Effect.Effect<StoredQuestion | undefined, StorageError>;
  };
  readonly prune: Effect.Effect<void>;
  readonly mcp: <A, E>(
    app: string,
    path: string,
    identity: CallerIdentity | undefined,
    work: (client: McpClient.McpClient) => Effect.Effect<A, E>,
    observe?: (message: unknown) => void,
    extra?: Readonly<Record<string, unknown>>,
    source?: CallSource,
    client?: { readonly skills?: boolean | undefined },
  ) => Effect.Effect<
    A,
    E | McpClientError.McpClientError | StorageError | PlatformStopped | AppHostFailed | AnswerLost
  >;
  readonly identity: (owner: string) => CallerIdentity;
  readonly pages?: AppsHostPages | undefined;
}

export interface AppsHostPages {
  readonly store: PageStore["Service"];
  readonly builder: PageBuilder["Service"];
  readonly rateLimit?: PublicRateLimit["Service"] | undefined;
  readonly versions?: VersionStore["Service"] | undefined;
  readonly sourceBlob?: SourceBlob | undefined;
}

export interface MemberList {
  readonly digest: string;
  readonly listing: ToolSearchListing;
  readonly tools: ReadonlyArray<McpTool>;
  readonly instructions: string | null;
  readonly listedTotal: number | null;
  readonly unavailable: ReadonlyArray<UnavailablePart> | null;
}

export interface ToolCallAnswer {
  readonly content: ReadonlyArray<unknown>;
  readonly structuredContent?: unknown;
  readonly _meta?: unknown;
  readonly isError?: boolean | undefined;
  readonly resultType?: unknown;
  readonly inputRequests?: unknown;
  readonly requestState?: unknown;
}

export const withCommandHint = (text: string, hint: string | undefined) =>
  hint === undefined ? text : `${text}${/[.!?]\s*$/u.test(text) ? "" : "."} ${hint}`;

const CALLER_REQUIRED = -32001;

const callerRequired = (error: unknown) => {
  if (!(error instanceof McpClientError.McpClientError)) return false;
  const reason = error.reason as { readonly code?: unknown; readonly data?: unknown };
  const data = reason.data;
  return (
    reason.code === CALLER_REQUIRED &&
    typeof data === "object" &&
    data !== null &&
    (data as { readonly reason?: unknown }).reason === "caller-required"
  );
};

const stampOf = (links: ReadonlyArray<{ readonly stamp: string }>) =>
  links.map((link) => link.stamp).join(",");

const memberOf = (caller: CallerIdentity) => `${caller.organization.id}:${caller.user.id}`;

const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) =>
      [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const MEMBER_REFRESH_EVERY_MS = 60_000;

const memberListing = (deployment: string, digest: string) =>
  Effect.map(sha256Hex(`${deployment}:${digest}`), (hex) => hex as ToolSearchListing);

const BUILD_ANSWER_LIMIT = Duration.minutes(5);
const DEPLOY_ANSWER_LIMIT = Duration.minutes(3);
const DEPLOY_IN_FLIGHT_LIMIT = Duration.millis(2 * Duration.toMillis(DEPLOY_ANSWER_LIMIT) + 60_000);
const BUILD_GRACE_MS = 3_600_000;

export const makeControlPlane = (options: {
  readonly host: Effect.Effect<AppsHost, AppsHostUnavailable>;
  readonly sql: SqlClient.SqlClient;
  readonly toolSearch: ToolSearchStore;
  readonly appUrl: (app: App) => Effect.Effect<string>;
  readonly identity: (owner: string) => CallerIdentity;
  readonly pages?: AppsHostPages | undefined;
  readonly refreshEveryMs?: number | undefined;
  readonly checkDescription?:
    | ((
        description: AppDescription,
      ) => Effect.Effect<string | undefined, StorageError | AppHostUnavailable>)
    | undefined;
  readonly hostLimits?: HostLimits | undefined;
  readonly background?: ((work: Effect.Effect<void>) => Effect.Effect<void>) | undefined;
  readonly afterAnswer?: AfterAnswer | undefined;
  readonly backgroundOutlivesRequests?: boolean | undefined;
  readonly relistTurns?: RelistTurnLimits | undefined;
  readonly storeGraceMs?: number | undefined;
  readonly accountsUrl?: ((app: string) => Effect.Effect<string, StorageError>) | undefined;
  readonly memberListLimits?: MemberListLimits | undefined;
  readonly memberRefreshEveryMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const { sql } = options;
    const memberRefreshMs = options.memberRefreshEveryMs ?? MEMBER_REFRESH_EVERY_MS;
    const memberLimits = options.memberListLimits ?? defaultMemberListLimits;
    let runningHint: AppsHost["commandHint"];
    const host = options.host.pipe(
      Effect.tap((running) =>
        Effect.sync(() => {
          runningHint = running.commandHint;
        }),
      ),
      Effect.mapError(() => new StorageError()),
    );
    const commandHint: ControlPlane["commandHint"] = (app, since, said) =>
      Effect.suspend(() => runningHint?.(app, since, said) ?? Effect.succeed(undefined));
    const migratedByDeadDeploy = (running: AppsHost, app: string, build: string) =>
      running.records(app, { op: "health" }).pipe(
        Effect.flatMap((answer) => {
          if (!answer.ok) return Effect.fail("unread" as const);
          const health = answer.value as RecordsHealth;
          if (health.deploying === build) return Effect.fail("still deploying" as const);
          return Effect.succeed(
            health.unknownMigrations?.build === build ? health.unknownMigrations : undefined,
          );
        }),
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 8 }),
        Effect.orElseSucceed(() => undefined),
      );
    const hostFailed = (error: AppsHostUnavailable) =>
      new AppHostUnavailable({ reason: error.message });
    const hostForDeploy = options.host.pipe(Effect.mapError(hostFailed));
    const index = yield* toolSearchIndex(options.toolSearch);
    const indexAt = yield* toolSearchIndexAt(options.toolSearch);
    const withSql = Effect.provideService(SqlClient.SqlClient, sql);
    const forgetPages = (app: string) =>
      Effect.gen(function* () {
        if (options.pages === undefined) return;
        yield* options.pages.store.retain(app, []);
        if (options.pages.versions !== undefined) yield* options.pages.versions.forget(app);
      }).pipe(Effect.mapError(() => new StorageError()));
    const storage = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      effect.pipe(
        withSql,
        Effect.mapError(() => new StorageError()),
      );
    const answers = (
      value: unknown,
      id: string | number,
    ): value is { readonly result?: unknown; readonly error?: unknown } =>
      typeof value === "object" &&
      value !== null &&
      (value as { readonly id?: unknown }).id === id &&
      ("result" in value || "error" in value);
    const answeredOutcome = (message: { readonly result?: unknown; readonly error?: unknown }) =>
      "result" in message
        ? (message.result as { readonly isError?: unknown } | null)?.isError === true
          ? ("tool_error" as const)
          : ("ok" as const)
        : undefined;
    const watcher = (
      running: AppsHost,
      app: string,
      identity: CallerIdentity | undefined,
      observe: ((message: unknown) => void) | undefined,
      extra: Readonly<Record<string, unknown>> | undefined,
      source: CallSource = { via: "agent" },
    ): Watched => {
      const seen: Watched["seen"] = {};
      const closingAnswers: Array<{
        readonly invocation: string;
        readonly outcome: "ok" | "tool_error";
        readonly status: number;
        readonly durationMs: number;
      }> = [];
      const remember = (error: unknown) => {
        if (error instanceof PlatformStopped) seen.stop = error;
        else if (error instanceof AppHostFailed && seen.stop === undefined) seen.stop = error;
        return error;
      };
      const watched: WatchedFetch = (input, init, message = messageOf(init?.body)) => {
        const method = typeof message?.method === "string" ? message.method : undefined;
        const invocation =
          source.invocation !== undefined && method === "tools/call"
            ? source.invocation
            : crypto.randomUUID();
        const id =
          method !== undefined &&
          (typeof message?.id === "string" || typeof message?.id === "number")
            ? message.id
            : undefined;
        const startedAt = Date.now();
        const sent = running.fetchFor(app, identity, { ...source, from: "gateway", invocation })(
          input,
          init,
        );
        return sent.then(
          (response) => {
            if (method === "tools/call" && response.headers.get(NOT_RUN_HEADER) !== null)
              return refusalOf(response).then((said) => {
                throw remember(new PlatformStopped(platformStops.refused(said)));
              });
            const answered = response.status >= 200 && response.status < 300;
            const awaited = answered && id !== undefined;
            const notArrived = (why: string) => {
              seen.lost = new AnswerLost(response.status, invocation, why);
            };
            if (response.body === null) {
              if (awaited) notArrived("the response had no body");
              return response;
            }
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const inspected = awaited || observe !== undefined;
            const messages = mcpMessages(response.headers.get("content-type") ?? "");
            let found = false;
            const seenMessage = (message: unknown) => {
              observe?.(message);
              if (!awaited || found || id === undefined || !answers(message, id)) return;
              found = true;
              const outcome = answeredOutcome(message);
              if (outcome !== undefined)
                closingAnswers.push({
                  invocation,
                  outcome,
                  status: response.status,
                  durationMs: Date.now() - startedAt,
                });
            };
            return new Response(
              new ReadableStream<Uint8Array>({
                pull: (controller) =>
                  reader.read().then(
                    (chunk) => {
                      if (chunk.done) {
                        if (inspected) {
                          for (const message of messages.push(decoder.decode()))
                            seenMessage(message);
                          for (const message of messages.end()) seenMessage(message);
                        }
                        if (awaited && !found)
                          notArrived(
                            messages.overflowed()
                              ? `an MCP message in the response was longer than ${MCP_PENDING_TEXT_LIMIT} characters, so Executor stopped reading it`
                              : "the response ended without a complete MCP message",
                          );
                        controller.close();
                        return;
                      }
                      if (inspected)
                        for (const message of messages.push(
                          decoder.decode(chunk.value, { stream: true }),
                        ))
                          seenMessage(message);
                      controller.enqueue(chunk.value);
                    },
                    (error: unknown) => {
                      if (awaited && !found)
                        notArrived(error instanceof Error ? error.message : String(error));
                      controller.error(remember(error));
                    },
                  ),
                cancel: (reason) => reader.cancel(reason),
              }),
              response,
            );
          },
          (error: unknown) => {
            throw remember(error);
          },
        );
      };
      return { fetch: withExecutorExtensions(watched, extra), seen, closingAnswers };
    };
    const closing =
      (watching: Watched, running: AppsHost, app: string) =>
      <A, E, R>(work: Effect.Effect<A, E, R>) =>
        work.pipe(
          Effect.mapError((error) => {
            const { lost, stop } = watching.seen;
            return lost ?? stop ?? error;
          }),
          Effect.ensuring(
            Effect.suspend(() =>
              watching.closingAnswers.length === 0
                ? Effect.void
                : background(
                    Effect.forEach(
                      watching.closingAnswers,
                      (row) =>
                        running.records(app, { op: "answered", ...row }).pipe(
                          Effect.catch((error) =>
                            Effect.logWarning("A call's row could not be closed from its answer", {
                              app,
                              invocation: row.invocation,
                              reason: error.message,
                            }),
                          ),
                        ),
                      { discard: true },
                    ),
                  ),
            ),
          ),
        );
    const mcp: ControlPlane["mcp"] = (app, path, identity, work, observe, extra, source, client) =>
      Effect.flatMap(host, (running) => {
        const watching = watcher(running, app, identity, observe, extra, source);
        return closing(
          watching,
          running,
          app,
        )(
          Effect.flatMap(McpClient.McpClient, work).pipe(
            Effect.provide(
              McpClient.layerHttp({
                name: "executor",
                version: "1.0.0",
                url: `http://app.internal${path}`,
                protocol: McpProtocol.v2026_07_28,
                discoveryLimits: { maxPages: memberListedPages, maxItems: memberListedTools },
                maxMessageBytes: memberListedBytes,
                ...(client?.skills === true ? { extensions: { skills: true } } : {}),
              }),
            ),
            Effect.provideService(HttpClient.HttpClient, hostHttpClient(watching.fetch)),
          ),
        );
      });
    const toolAnswerOf = (
      result: unknown,
    ): Effect.Effect<ToolCallAnswer, McpClientError.McpClientError> => {
      const record = recordOf(result);
      if (record?.resultType === "input_required")
        return Effect.succeed({
          content: [],
          resultType: "input_required",
          ...(record.inputRequests === undefined ? {} : { inputRequests: record.inputRequests }),
          ...(record.requestState === undefined ? {} : { requestState: record.requestState }),
        });
      return Schema.decodeUnknownEffect(McpSchema.CallToolResult)(result).pipe(
        Effect.map((decoded): ToolCallAnswer => ({
          content: decoded.content,
          ...(decoded.structuredContent === undefined
            ? {}
            : { structuredContent: decoded.structuredContent }),
          ...(decoded.isError === undefined ? {} : { isError: decoded.isError }),
          ...(decoded._meta === undefined ? {} : { _meta: decoded._meta }),
        })),
        Effect.mapError(
          (cause) =>
            new McpClientError.McpClientError({
              reason: new McpClientError.ValidationError({
                description: "Invalid MCP payload",
                cause,
              }),
            }),
        ),
      );
    };
    const decodeCallDescriptor = (descriptor: unknown) =>
      Schema.decodeUnknownEffect(McpSchema.Tool)(descriptor).pipe(
        Effect.mapError(
          (cause) =>
            new McpClientError.McpClientError({
              reason: new McpClientError.ValidationError({
                description: "Invalid MCP tool descriptor",
                cause,
              }),
            }),
        ),
      );
    const callTool: ControlPlane["callTool"] = (
      app,
      path,
      identity,
      call,
      observe,
      extra,
      source = { via: "agent" },
    ) =>
      Effect.flatMap(host, (running) => {
        const watching = watcher(running, app, identity, observe, extra, source);
        const exchange = Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* McpClient.http({
              url: `http://app.internal${path}`,
              protocol: McpProtocol.v2026_07_28,
              maxMessageBytes: memberListedBytes,
            });
            const descriptor = yield* decodeCallDescriptor({
              name: call.name,
              inputSchema: call.inputSchema,
              ...(call.description === undefined ? {} : { description: call.description }),
            });
            const response = yield* transport.request(
              {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: call.name,
                  arguments: call.arguments,
                },
              },
              descriptor,
            );
            if ("error" in response)
              return yield* new McpClientError.McpClientError({
                reason: new McpClientError.ProtocolError({
                  code: response.error.code,
                  data: response.error.data,
                  description: response.error.message,
                }),
              });
            return yield* toolAnswerOf(response.result);
          }),
        ).pipe(Effect.provideService(HttpClient.HttpClient, hostHttpClient(watching.fetch)));
        return closing(watching, running, app)(exchange);
      });
    const listFrom = (
      app: string,
      mcpPath: string,
      declared: string | null,
      caller: CallerIdentity | undefined,
    ) => {
      let ttlMs: number | null = null;
      let serverIcons: ReadonlyArray<ListedIcon> = [];
      let serves: Serves | null = null;
      const listing = (via: string) =>
        mcp(
          app,
          mcpPath,
          caller,
          (client) => {
            serverIcons = client.serverInfo?.icons ?? [];
            const { prompts, resources } = client.capabilities;
            serves = { prompts: prompts !== undefined, resources: resources !== undefined };
            return Effect.map(client.listTools(), (listed) => {
              const tools = listed.filter((tool) => partMarker(tool) === undefined);
              return {
                mcpPath,
                ttlMs,
                serverIcons,
                listedIcons: tools.map((tool) => ({ tool: tool.name, icons: tool.icons ?? [] })),
                instructions: client.instructions ?? declared,
                unavailable: unavailableOf(listed),
                serves,
                tools: tools.map(storedToolOf),
              };
            });
          },
          (message) => {
            const result = recordOf(recordOf(message)?.result);
            if (
              result !== undefined &&
              Array.isArray(result.tools) &&
              typeof result.ttlMs === "number"
            )
              ttlMs = result.ttlMs;
          },
          undefined,
          { via },
        );
      const instructionsKeptByListing = <A extends { readonly instructions: string | null }>(
        listed: A,
      ) =>
        Effect.map(
          mcp(
            app,
            mcpPath,
            caller,
            (client) => Effect.succeed(client.instructions ?? declared),
            undefined,
            undefined,
            { via: "internal" },
          ),
          (instructions) => ({ ...listed, instructions }),
        );
      const since = Date.now();
      const hint = (said: string) => commandHint(app, since, said);
      return listing("internal").pipe(
        Effect.catchIf(
          (error) =>
            error instanceof AnswerLost ||
            error instanceof AppHostUnanswered ||
            error instanceof PlatformStopped,
          () => listing("resent:internal"),
        ),
        Effect.flatMap(instructionsKeptByListing),
        Effect.flatMap((listed) => {
          const failed = listed.unavailable?.filter((part) => part.kind === "failed") ?? [];
          if (failed.length === 0) return Effect.succeed(listed);
          return Effect.map(hint(failed.map((part) => part.message).join("\n")), (added) => ({
            ...listed,
            unavailable:
              listed.unavailable?.map((part) =>
                part.kind === "failed"
                  ? { ...part, message: withCommandHint(part.message, added) }
                  : part,
              ) ?? null,
          }));
        }),
        Effect.map((listed) => ({ ...listed, perMember: false })),
        Effect.catchIf(
          (error) => caller === undefined && callerRequired(error),
          () =>
            Effect.succeed({
              mcpPath,
              ttlMs: null,
              serverIcons,
              listedIcons: [] as ReadonlyArray<ListedToolIcons>,
              instructions: declared,
              unavailable: null,
              serves,
              tools: [] as ReadonlyArray<McpTool>,
              perMember: true,
            }),
        ),
        Effect.catch((error) =>
          Effect.flatMap(
            hint(String(error)),
            (added) =>
              new ListingFailed({
                message: withCommandHint(
                  `The app's MCP server did not list its tools: ${String(error)}`,
                  added,
                ),
              }),
          ),
        ),
      );
    };
    const listTools = (
      app: string,
      description: AppDescription,
    ): Effect.Effect<
      {
        readonly mcpPath: string | null;
        readonly ttlMs: number | null;
        readonly serverIcons: ReadonlyArray<ListedIcon>;
        readonly listedIcons: ReadonlyArray<ListedToolIcons>;
        readonly tools: ReadonlyArray<McpTool>;
        readonly instructions: string | null;
        readonly unavailable: ReadonlyArray<UnavailablePart> | null;
        readonly serves: Serves | null;
        readonly perMember: boolean;
      },
      ListingFailed
    > => {
      const mcpPath = description.mcp === "unknown" ? "/mcp" : (description.mcp?.path ?? null);
      const declared =
        description.mcp === "unknown" ? null : (description.mcp?.instructions ?? null);
      if (mcpPath === null)
        return Effect.succeed({
          mcpPath,
          ttlMs: null,
          serverIcons: [],
          listedIcons: [] as ReadonlyArray<ListedToolIcons>,
          tools: [] as ReadonlyArray<McpTool>,
          instructions: null,
          unavailable: null,
          serves: null,
          perMember: false,
        });
      return listFrom(app, mcpPath, declared, undefined);
    };
    const builtIconOf = (app: string, build: string) =>
      options.pages === undefined
        ? Effect.succeed(undefined)
        : options.pages.store.read(app, build, "icon.svg").pipe(
            Effect.map(Option.getOrUndefined),
            Effect.orElseSucceed(() => undefined),
          );
    const iconed = (
      app: string,
      build: string,
      listed: {
        readonly tools: ReadonlyArray<McpTool>;
        readonly listedIcons: ReadonlyArray<ListedToolIcons>;
        readonly serverIcons: ReadonlyArray<ListedIcon>;
      },
    ) =>
      Effect.gen(function* () {
        const built = yield* builtIconOf(app, build);
        let binary = "";
        for (const byte of built ?? []) binary += String.fromCharCode(byte);
        const builtIcons =
          built === undefined ? [] : [{ src: `data:image/svg+xml;base64,${btoa(binary)}` }];
        const appIcons: ReadonlyArray<ListedIcon> = [...builtIcons, ...listed.serverIcons];
        const kept = yield* keptIcons(
          [...appIcons, ...listed.listedIcons.flatMap((entry) => entry.icons)],
          (src) =>
            Effect.flatMap(host, (running) => running.icon(src)).pipe(
              Effect.mapError(() => "the app host could not check it"),
            ),
          (reason: string) => reason,
        );
        for (const dropped of kept.dropped)
          yield* Effect.logWarning("A tool's icon was left out", {
            app,
            ...droppedIconFields(dropped),
          });
        const iconsByTool = new Map<string, ReadonlyArray<ListedIcon>>();
        for (const entry of listed.listedIcons)
          if (!iconsByTool.has(entry.tool)) iconsByTool.set(entry.tool, entry.icons);
        const tools = listed.tools.map((tool): McpTool => {
          const icons = (iconsByTool.get(tool.name) ?? []).flatMap((icon) => {
            const found = kept.kept.get(icon.src);
            return found === undefined
              ? []
              : [
                  {
                    hash: found.hash,
                    mimeType: found.mimeType,
                    ...(found.sizes === undefined ? {} : { sizes: found.sizes }),
                    ...(icon.theme === undefined ? {} : { theme: icon.theme }),
                  },
                ];
          });
          return icons.length === 0 ? tool : { ...tool, icons };
        });
        const ordered = new Map<string, AppIconEntry>();
        for (const icon of appIcons) {
          const found = kept.kept.get(icon.src);
          if (found === undefined) continue;
          const seen = ordered.get(found.hash);
          ordered.set(
            found.hash,
            seen === undefined
              ? { hash: found.hash, ...(icon.theme === undefined ? {} : { theme: icon.theme }) }
              : seen.theme === icon.theme
                ? seen
                : { hash: found.hash },
          );
        }
        const appOrder = [...ordered.values()];
        return { tools, stored: kept.stored, appOrder };
      });
    const writeIndex = (
      row: { readonly app: string; readonly owner: string; readonly id: VersionId },
      tools: ReadonlyArray<McpTool>,
      at: number,
    ) =>
      index(
        {
          listing: row.id as unknown as ToolSearchListing,
          owner: row.owner as OwnerId,
          app: AppId.make(row.app),
          version: row.id,
          accounts: noAccounts,
          at,
        },
        {
          catalog: { version: row.id, accounts: noAccounts },
          items: tools
            .filter((tool) => visibleToModel(tool.ui))
            .map((tool) => ({
              ...tool,
              name: ToolName.make(tool.name),
              app: AppId.make(row.app),
              version: row.id,
            })),
          routers: [],
        },
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => new StorageError()),
      );
    const withSettingsChange =
      (deployment: string) =>
      <A extends object, E>(listing: Effect.Effect<A, E>) =>
        Effect.flatMap(storage(readSettingsChange(deployment)), (settingsChange) =>
          Effect.map(listing, (listed) => ({ ...listed, settingsChange })),
        );
    const expired = (deployment: ActiveDeployment, now: number) =>
      deployment.mcp_path !== null &&
      (deployment.needs_setup !== null ||
        deployment.unavailable !== null ||
        deployment.listed_at === null ||
        now >= deployment.listed_at.getTime() + listingFreshForMs(deployment.tools_ttl_ms));
    const leaseMs = options.refreshEveryMs ?? REFRESH_EVERY_MS;
    const due = (deployment: ActiveDeployment, now: number) =>
      expired(deployment, now) &&
      (deployment.refreshed_at === null || now >= deployment.refreshed_at.getTime() + leaseMs);
    const freshen = (app: string, known?: ActiveDeployment) =>
      Effect.gen(function* () {
        const deployment =
          known ?? (yield* storage(readActive([app])).pipe(Effect.map((rows) => rows[0])));
        const now = yield* Clock.currentTimeMillis;
        if (deployment === undefined || deployment.mcp_path === null || !due(deployment, now))
          return false;
        if (!(yield* storage(claimRefresh(deployment.id, leaseMs)))) return false;
        const fetched = yield* listFrom(
          app,
          deployment.mcp_path,
          deployment.instructions,
          undefined,
        ).pipe(withSettingsChange(deployment.id));
        const withIcons = yield* iconed(app, deployment.build, fetched);
        const listed = { ...fetched, tools: withIcons.tools };
        yield* storage(storeIcons(deployment.id, withIcons.stored, withIcons.appOrder));
        const listedAt = new Date(yield* Clock.currentTimeMillis);
        const recorded = yield* storage(
          recordListing({
            id: deployment.id,
            settingsChange: listed.settingsChange,
            tools: listed.tools,
            instructions: listed.instructions,
            unavailable: listed.unavailable,
            serves: listed.serves,
            ttlMs: listed.ttlMs,
            listedAt,
          }),
        );
        if (!recorded) return true;
        if (listed.perMember !== deployment.per_member)
          if (listed.perMember !== deployment.per_member)
            yield* storage(
              listed.perMember ? markPerMember(deployment.id) : unmarkPerMember(deployment.id),
            );
        yield* writeIndex(
          { app, owner: deployment.owner, id: VersionId.make(deployment.id) },
          listed.tools,
          listedAt.getTime(),
        );
        return true;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("A new-format app's tool listing could not be refreshed", {
            app,
            error: String(error),
          }).pipe(Effect.as(false)),
        ),
        Effect.withSpan("apps-host.freshen", { attributes: { "executor.app.id": app } }),
      );
    const relisting = new Map<
      string,
      Deferred.Deferred<ActiveDeployment | undefined, ListingFailed>
    >();
    const relist = (app: string) =>
      Effect.gen(function* () {
        const shared = relisting.get(app);
        if (shared !== undefined) return yield* Deferred.await(shared);
        const done = yield* Deferred.make<ActiveDeployment | undefined, ListingFailed>();
        relisting.set(app, done);
        const work = Effect.gen(function* () {
          const deployment = (yield* storage(readActive([app])))[0];
          if (deployment === undefined || deployment.mcp_path === null) return deployment;
          const fetched = yield* listFrom(
            app,
            deployment.mcp_path,
            deployment.instructions,
            undefined,
          ).pipe(withSettingsChange(deployment.id));
          const withIcons = yield* iconed(app, deployment.build, fetched);
          const listed = { ...fetched, tools: withIcons.tools };
          yield* storage(storeIcons(deployment.id, withIcons.stored, withIcons.appOrder));
          const listedAt = new Date(yield* Clock.currentTimeMillis);
          const recorded = yield* storage(
            recordListing({
              id: deployment.id,
              settingsChange: listed.settingsChange,
              tools: listed.tools,
              instructions: listed.instructions,
              unavailable: listed.unavailable,
              serves: listed.serves,
              ttlMs: listed.ttlMs,
              listedAt,
            }),
          );
          if (!recorded) return (yield* storage(readActive([app])))[0];
          if (listed.perMember !== deployment.per_member)
            yield* storage(
              listed.perMember ? markPerMember(deployment.id) : unmarkPerMember(deployment.id),
            );
          yield* writeIndex(
            { app, owner: deployment.owner, id: VersionId.make(deployment.id) },
            listed.tools,
            listedAt.getTime(),
          );
          return (yield* storage(readActive([app])))[0];
        }).pipe(
          Effect.mapError((error) =>
            error instanceof ListingFailed ? error : new ListingFailed({ message: String(error) }),
          ),
          Effect.ensuring(Effect.sync(() => relisting.delete(app))),
        );
        yield* background(
          Effect.asVoid(Deferred.complete(done, work)).pipe(
            Effect.onInterrupt(() =>
              Deferred.fail(
                done,
                new ListingFailed({ message: "the listing was stopped before it finished" }),
              ),
            ),
          ),
        );
        return yield* Deferred.await(done);
      }).pipe(Effect.withSpan("apps-host.relist", { attributes: { "executor.app.id": app } }));
    const activate = (row: {
      readonly app: string;
      readonly owner: string;
      readonly id: VersionId;
      readonly build: string;
      readonly description: AppDescription;
      readonly createdAt: Date;
      readonly failure: StartFailure | null;
    }) =>
      Effect.gen(function* () {
        const unlisted = {
          mcpPath: row.description.mcp === "unknown" ? "/mcp" : (row.description.mcp?.path ?? null),
          ttlMs: null,
          serverIcons: [],
          listedIcons: [] as ReadonlyArray<ListedToolIcons>,
          tools: [] as ReadonlyArray<McpTool>,
          instructions: null,
          unavailable: null,
          serves: null,
          perMember: false,
        };
        const tried =
          row.failure === null
            ? yield* Effect.result(listTools(row.app, row.description))
            : undefined;
        const fetched = tried === undefined || tried._tag === "Failure" ? unlisted : tried.success;
        const withIcons = yield* iconed(row.app, row.build, fetched);
        const listed = { ...fetched, tools: withIcons.tools };
        const setup: StartFailure | null =
          row.failure !== null
            ? row.failure
            : tried?._tag === "Failure"
              ? ({
                  reason: "listing-failed",
                  message: tried.failure.message,
                  settings: [],
                } as unknown as StartFailure)
              : null;
        yield* recordActivation({
          id: row.id,
          app: row.app,
          description: row.description,
          mcpPath: listed.mcpPath,
          tools: listed.tools,
          instructions: listed.instructions,
          unavailable: listed.unavailable,
          serves: listed.serves,
          ttlMs: listed.ttlMs,
          listedAt: setup === null ? new Date(yield* Clock.currentTimeMillis) : null,
          needsSetup: setup,
        }).pipe(
          withSql,
          Effect.catchIf(
            (error) => !neverRecorded(error),
            () => Effect.fail(new StorageError()),
          ),
        );
        yield* storage(storeIcons(row.id, withIcons.stored, withIcons.appOrder));
        if (listed.perMember) yield* storage(markPerMember(row.id));
        yield* writeIndex(row, listed.tools, row.createdAt.getTime());
        yield* (yield* host).deployed(row.app, row.build).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The app host was not told a version was recorded", {
              app: row.app,
              build: row.build,
              reason: error.message,
            }),
          ),
        );
        return listed.unavailable;
      });
    const recoveredPage = (app: string, build: string, publicPaths: ReadonlyArray<string>) => {
      const store = options.pages?.store;
      return store === undefined
        ? Effect.void
        : Effect.gen(function* () {
            const manifest = yield* store.manifest(app, build);
            if (Option.isNone(manifest)) return;
            yield* store.activated(app, build, {
              publicAssets: hasPublicPage({ files: new Set(manifest.value.files) }, publicPaths),
            });
          }).pipe(Effect.ignore);
    };
    const activateServing = (row: {
      readonly app: string;
      readonly owner: string;
      readonly id: VersionId;
      readonly build: string;
      readonly createdAt: Date;
    }) =>
      Effect.gen(function* () {
        const running = yield* host;
        const serving = yield* running
          .running(row.app)
          .pipe(Effect.mapError(() => new StorageError()));
        if (serving === null || serving.build !== row.build)
          return yield* storage(markFailed(row.id));
        yield* activate({
          ...row,
          description: serving.description,
          failure: serving.description.startFailure ?? null,
        });
        yield* recoveredPage(row.app, row.build, serving.description.publicPaths);
      });
    const reconcile = (app: string | "all") =>
      Effect.gen(function* () {
        const pending = yield* storage(readPending(app));
        if (pending.length === 0) return;
        for (const row of pending) {
          yield* activateServing({
            app: row.app,
            owner: row.owner,
            id: VersionId.make(row.id),
            build: row.build,
            createdAt: row.created_at,
          }).pipe(
            Effect.catchTags({
              FormatTaken: () => storage(markFailed(row.id)),
              AppRemoving: () => storage(markFailed(row.id)),
            }),
            Effect.catch((error) =>
              Effect.logWarning("A new-format deployment is still pending after a check", {
                app: row.app,
                deployment: row.id,
                error: String(error),
              }),
            ),
          );
        }
      }).pipe(Effect.withSpan("apps-host.reconcile"));
    const deploy: ControlPlane["deploy"] = ({ app, files, commit }) =>
      Effect.gen(function* () {
        const unportable = unportablePath(files.map((file) => file.path));
        if (unportable !== undefined)
          return yield* new VersionBuildFailed({
            owner: app.owner,
            name: app.name,
            reason: unportable,
            stage: "source",
            message: `App build failed at the source stage: ${unportable}`,
          });
        yield* reconcile(app.id);
        const running = yield* hostForDeploy;
        const failed = (
          stage: "source" | "dependencies" | "compile" | "migrate" | "declaration",
          message: string,
          recovery?: VersionBuildFailed["recovery"],
        ) =>
          new VersionBuildFailed({
            owner: app.owner,
            name: app.name,
            reason: message,
            stage,
            message: `App build failed at the ${stage} stage: ${message}`,
            ...(recovery === undefined ? {} : { recovery }),
          });
        const builtInPage = takesBuiltInBuild(files.map((file) => file.path));
        const source = textFiles(
          builtInPage ? files : files.filter((file) => !file.path.startsWith("ui/")),
        );
        const pages = options.pages;
        const [built, fromBuilder] = yield* Effect.all(
          [
            running.build(source, app.owner).pipe(
              Effect.timeoutOrElse({
                duration: BUILD_ANSWER_LIMIT,
                orElse: () =>
                  Effect.fail(
                    new AppsHostUnavailable({
                      message: `The app host did not answer the build within ${Duration.format(BUILD_ANSWER_LIMIT)}. The server's log, under the source "app host", names the build's last step.`,
                    }),
                  ),
              }),
              Effect.mapError(hostFailed),
            ),
            pages === undefined ||
            !hasPage(Object.fromEntries(files.map((file) => [file.path, ""] as const))) ||
            builtInPage
              ? Effect.succeed(undefined)
              : (
                  prebuiltFromSource(app.code, files, pages.sourceBlob) ??
                  pageSourceOf(
                    app.code,
                    files.filter((file) => file.path.startsWith("ui/") || !("object" in file)),
                    pages.sourceBlob,
                  ).pipe(Effect.flatMap(buildPage))
                ).pipe(Effect.provideService(PageBuilder, pages.builder), Effect.result),
          ],
          { concurrency: 2 },
        );
        if (!built.ok) {
          if (built.error.outOfMemory === true)
            return yield* failed(
              "compile",
              built.error.message,
              failedBeforeSaving({ id: app.id, hasVersion: undefined }),
            );
          const tooLarge = built.error.tooLargeFile;
          const refused =
            tooLarge === undefined || source[tooLarge] === undefined
              ? undefined
              : compiledFileFailure(tooLarge, source[tooLarge]);
          return yield* refused === undefined
            ? failed("compile", built.error.message)
            : versionBuildFailed(app.owner, app.name, refused);
        }
        let page = fromBuilder;
        const builtIn = built.value.page;
        if (builtIn !== undefined && pages !== undefined) {
          const described = yield* describeBuiltPage(
            [
              ...builtIn.files.map((file) =>
                pageFileOf(
                  file.path,
                  inlineBytes({ path: file.path, encoding: "base64", content: file.base64 }),
                ),
              ),
              ...builtInPublicFiles(app.code, files, pages.sourceBlob),
            ],
            Object.fromEntries(files.map((file) => [file.path, ""] as const)),
            { builtBy: "host", installMs: 0, buildMs: builtIn.buildMs },
            builtIn.files.map((file) => file.path),
          ).pipe(Effect.result);
          if (described._tag === "Failure")
            return yield* failed(
              pageStage[described.failure.stage],
              `The page (ui/): ${described.failure.message}`,
            );
          page = described;
        }
        if (page?._tag === "Failure")
          return yield* failed(
            pageStage[page.failure.stage],
            `The page (ui/): ${page.failure.message}`,
          );
        const build = BuildId.make(`bld_${crypto.randomUUID()}`);
        const notBuilt =
          page?._tag === "Success" && page.success?.builtBy === "none" ? page.success : undefined;
        if (notBuilt !== undefined)
          yield* Effect.logWarning("The app's page was not built", {
            app: app.id,
            message: notBuilt.message,
          });
        let referenceFiles: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }> =
          [];
        let publishedPage: BuiltPage | undefined;
        if (
          pages !== undefined &&
          page?._tag === "Success" &&
          page.success !== undefined &&
          page.success.builtBy !== "none"
        ) {
          for (const warning of page.success.warnings)
            yield* Effect.logWarning("The app's page built with a warning", {
              app: app.id,
              warning,
            });
          referenceFiles = yield* readsForReferences(page.success.files).pipe(
            Effect.mapError((error) =>
              failed(pageStage[error.stage], `The page (ui/): ${error.message}`),
            ),
          );
          publishedPage = page.success;
        }
        const deployStep = (step: string) =>
          Effect.logInfo(`[apps-host deploy] ${step}`, { app: app.id, build }).pipe(
            Effect.annotateLogs("source", "app host"),
          );
        yield* deployStep("storing the build");
        const { preview, warnings: builtWarnings, appsVersion, ...stored } = built.value;
        yield* running
          .storeBuild(build, { ...stored, url: yield* options.appUrl(app) })
          .pipe(Effect.mapError(hostFailed));
        const previewStored =
          preview === undefined
            ? undefined
            : yield* running.storePreview(build, preview).pipe(
                Effect.as(undefined),
                Effect.catch((error) =>
                  Effect.succeed(
                    `The preview (preview.ts) was built but not kept, so the app's listing shows none: ${error.message}`,
                  ),
                ),
              );
        const buildWarnings = [
          ...(builtWarnings ?? []),
          ...(previewStored === undefined ? [] : [previewStored]),
        ];
        for (const warning of buildWarnings)
          yield* Effect.logWarning("The app built with a warning", { app: app.id, warning });
        yield* deployStep("build stored; asking the app host to describe it");
        const described = yield* running.describe(app.id, build).pipe(
          Effect.mapError(hostFailed),
          Effect.timeoutOrElse({
            duration: Duration.millis(appLoadLimit.ms),
            orElse: () =>
              Effect.gen(function* () {
                yield* deployStep(
                  `the load did not finish within ${Duration.format(Duration.millis(appLoadLimit.ms))}; restarting the app host`,
                );
                if (running.restartHost !== undefined) yield* running.restartHost;
                return yield* failed(
                  "declaration",
                  unfinishedLoad(
                    Duration.format(Duration.millis(appLoadLimit.ms)),
                    running.restartHost !== undefined,
                  ),
                );
              }),
          }),
        );
        yield* deployStep(
          described.ok ? "described" : `describe refused: ${described.error.message}`,
        );
        if (!described.ok) return yield* failed("declaration", described.error.message);
        const startFailure = described.value.startFailure;
        if (startFailure !== null && startFailure.reason === "start-failed")
          return yield* failed("declaration", `The app could not start: ${startFailure.message}`);
        const declarationRefused =
          options.checkDescription === undefined
            ? undefined
            : yield* options.checkDescription(described.value);
        if (declarationRefused !== undefined)
          return yield* failed("declaration", declarationRefused);
        const version = VersionId.make(`dpl_${crypto.randomUUID()}`);
        const createdAt = new Date(yield* Clock.currentTimeMillis);
        const previous = yield* running.running(app.id).pipe(Effect.mapError(hostFailed));
        const packaged = yield* packagedSkills(source);
        const pending = yield* recordPending({
          id: version,
          app: app.id,
          owner: app.owner,
          build,
          sourceCommit: commit,
          skills: packaged.skills,
          createdAt,
        }).pipe(withSql, Effect.result);
        if (pending._tag === "Failure")
          return yield* Schema.is(AppRemoving)(pending.failure)
            ? failed("declaration", appRemovingMessage)
            : new StorageError();
        if (pages !== undefined && publishedPage !== undefined)
          yield* pages.store.put(app.id, build, publishedPage).pipe(
            Effect.tapError(() => storage(markFailed(version)).pipe(Effect.ignore)),
            Effect.mapError(() => new StorageError()),
          );
        yield* deployStep("asking the app host to deploy it");
        const deployed = yield* running.deploy(app.id, build, app.owner).pipe(
          Effect.timeoutOrElse({
            duration: DEPLOY_ANSWER_LIMIT,
            orElse: () =>
              Effect.fail(
                new AppsHostUnavailable({
                  message: `The app host did not answer the deploy within ${Duration.format(DEPLOY_ANSWER_LIMIT)}.`,
                }),
              ),
          }),
          Effect.catch((error) =>
            Effect.gen(function* () {
              const ahead = yield* migratedByDeadDeploy(running, app.id, build);
              const nowRunning = yield* running
                .running(app.id)
                .pipe(Effect.orElseSucceed(() => null));
              const oldBuildAnswers =
                ahead === undefined &&
                previous !== null &&
                nowRunning !== null &&
                nowRunning.build === previous.build;
              if (nowRunning?.build === build || oldBuildAnswers) {
                const again = yield* running.deploy(app.id, build, app.owner).pipe(
                  Effect.timeoutOrElse({
                    duration: DEPLOY_ANSWER_LIMIT,
                    orElse: () =>
                      Effect.fail(
                        new AppsHostUnavailable({
                          message: `The app host did not answer the deploy within ${Duration.format(DEPLOY_ANSWER_LIMIT)}.`,
                        }),
                      ),
                  }),
                  Effect.result,
                );
                if (again._tag === "Success") return again.success;
              }
              yield* storage(markFailed(version)).pipe(Effect.ignore);
              return yield* new AppHostUnavailable({
                reason:
                  ahead === undefined
                    ? error.message
                    : migratedWithoutAnswer(
                        error.message,
                        ahead.migrations.map(
                          ([id, name]) => `${String(id).padStart(4, "0")}_${name}`,
                        ),
                      ),
              });
            }),
          ),
        );
        if (!deployed.ok) {
          yield* storage(markFailed(version));
          if (deployed.error.reason === "AppRemoved") {
            yield* forgetPages(app.id).pipe(Effect.ignore);
            return yield* failed("declaration", appRemovingMessage);
          }
          return yield* failed("migrate", deployed.error.message);
        }
        if (options.pages?.versions !== undefined)
          yield* options.pages.versions
            .record(app.id, {
              id: version,
              owner: app.owner,
              build,
              sourceCommit: commit,
              createdAt: createdAt.getTime(),
              files,
            })
            .pipe(
              Effect.retry({ schedule: Schedule.exponential("200 millis"), times: 2 }),
              Effect.catch((error) =>
                Effect.logWarning("A version's source could not be kept", {
                  app: app.id,
                  version,
                  reason: error.message,
                }),
              ),
            );
        const activation = activate({
          app: app.id,
          owner: app.owner,
          id: version,
          build,
          description: deployed.value.description,
          createdAt,
          failure: deployed.value.failure,
        });
        const recorded = yield* activation.pipe(
          Effect.retry({
            schedule: Schedule.exponential("200 millis"),
            times: 4,
            while: (error) => !neverRecorded(error),
          }),
          Effect.result,
        );
        if (recorded._tag === "Failure") {
          if (Schema.is(FormatTaken)(recorded.failure))
            return yield* failed("declaration", formatTakenMessage);
          if (Schema.is(AppRemoving)(recorded.failure)) {
            yield* forgetPages(app.id).pipe(Effect.ignore);
            return yield* failed("declaration", appRemovingMessage);
          }
          if (options.backgroundOutlivesRequests !== false)
            yield* background(
              activateServing({
                app: app.id,
                owner: app.owner,
                id: version,
                build,
                createdAt,
              }).pipe(
                Effect.retry({
                  schedule: Schedule.spaced("30 seconds"),
                  while: (error) => !neverRecorded(error),
                }),
                Effect.tap(() =>
                  Effect.logInfo("A live version's activation was recorded", {
                    app: app.id,
                    version,
                  }),
                ),
                Effect.ignore,
              ),
            );
          return yield* new AppHostUnavailable({
            reason: `The new version is live on the app host, but Executor could not record it yet (${String(recorded.failure)}); it keeps trying. Its tools are listed once it is recorded.`,
          });
        }
        if (options.pages !== undefined) {
          const store = options.pages.store;
          const builtPage =
            page?._tag === "Success" &&
            page.success !== undefined &&
            page.success.builtBy !== "none"
              ? page.success
              : undefined;
          yield* storage(
            retainPageBuilds(
              app.id,
              previous === null ? [build] : [build, previous.build],
              new Date(createdAt.getTime() - Duration.toMillis(DEPLOY_IN_FLIGHT_LIMIT)),
              (owner, builds) =>
                Effect.andThen(
                  builtPage === undefined
                    ? Effect.void
                    : store
                        .activated(owner, build, {
                          publicAssets: hasPublicPage(
                            { files: new Set(builtPage.files.map((file) => file.path)) },
                            deployed.value.description.publicPaths,
                          ),
                        })
                        .pipe(Effect.ignore),
                  store.retain(owner, builds),
                ),
            ),
          ).pipe(Effect.ignore);
        }
        if (page?._tag === "Success" && page.success?.builtBy === "host")
          yield* running
            .records(app.id, {
              op: "pageBuilt",
              version,
              build,
              installMs: page.success.installMs,
              buildMs: page.success.buildMs,
              files: page.success.files.length,
              bytes: page.success.files.reduce((total, file) => total + file.size, 0),
              warnings: page.success.warnings,
              ...(builtIn === undefined ? {} : { builtIn: true }),
            })
            .pipe(Effect.ignore);
        yield* background(Effect.asVoid(prune));
        const warnings = scheduledJobWarnings(
          deployed.value.description,
          options.hostLimits ?? defaultHostLimits,
          yield* Clock.currentTimeMillis,
        );
        const unknownMigrations = deployed.value.migrated.unknown;
        const privateAddresses = yield* privateAddressWarnings(
          deployed.value.description.accounts,
          source,
          running.refusedAddresses,
        );
        const allWarnings: ReadonlyArray<DeployWarning> = [
          ...warnings,
          ...(unknownMigrations.length === 0
            ? []
            : [
                {
                  code: "UnknownMigrations" as const,
                  message: unknownMigrationsMessage(unknownMigrations),
                },
              ]),
          ...(notBuilt === undefined
            ? []
            : [{ code: "PageNotBuilt" as const, message: notBuilt.message }]),
          ...unlistedPorts(deployed.value.description.accounts, source).map((message) => ({
            code: "HostPortNotListed" as const,
            message,
          })),
          ...privateAddresses.map((message) => ({
            code: "PrivateAddressRefused" as const,
            message,
          })),
          ...packaged.leftOut.map((message) => ({ code: "SkillLeftOut" as const, message })),
          ...refusedSkillMessages(deployed.value.description.mcp).map((message) => ({
            code: "SkillLeftOut" as const,
            message,
          })),
          ...unrunResponses(source).map((message) => ({
            code: "ResponseNotRun" as const,
            message,
          })),
          ...buildWarnings.map((message) => ({ code: "PreviewNotBuilt" as const, message })),
          ...(appsVersion === undefined
            ? []
            : [{ code: "AppsVersionDiffers" as const, message: appsVersion }]),
          ...(page?._tag === "Success" &&
          page.success !== undefined &&
          page.success.builtBy !== "none"
            ? page.success.warnings.map((message) => ({
                code: "PageBuildWarning" as const,
                message,
              }))
            : []),
          ...(() => {
            if (page?._tag !== "Success" || page.success === undefined) return [];
            if (page.success.builtBy === "none") return [];
            const unshared = unsharedReferences(
              page.success.files.map((file) => file.path),
              referenceFiles,
              deployed.value.description.publicPaths,
            );
            return unshared.length === 0
              ? []
              : [
                  {
                    code: "PageFilesNotPublic" as const,
                    message: unsharedReferencesMessage(unshared),
                  },
                ];
          })(),
          ...(() => {
            const description = deployed.value.description;
            const declaresUserAccount = description.accounts.some(
              (account) => account.owner === "user",
            );
            const ownTools =
              description.mcp !== null && description.mcp !== "unknown"
                ? (description.mcp.ownTools ?? [])
                : [];
            return declaresUserAccount && ownTools.includes("connect")
              ? [
                  {
                    code: "ConnectReserved" as const,
                    message:
                      "This app declares a member account and has its own tool named connect. While a member has not linked an account, Executor lists the app's connect tool, which answers the secure link to link it, in place of the app's own; the app's own connect is listed again once every account is linked.",
                  },
                ]
              : [];
          })(),
          ...(recorded.success ?? []).map((part) => {
            const said = part.message.trimEnd();
            return {
              code: "PartUnavailable" as const,
              message: `${part.prefix === null ? "The app's own tools" : `The tools under “${part.prefix}”`} did not list at deploy: ${said}${/[.!?]$/u.test(said) ? "" : "."} The rest of the app's tools are listed.`,
            };
          }),
        ];
        const hooks = deployed.value.description.hooks;
        return {
          ...(allWarnings.length === 0 ? {} : { warnings: allWarnings }),
          ...(hooks === undefined ? {} : { accountHooks: hooks }),
          app: { ...app, activeVersion: version },
          version: {
            id: version,
            code: app.code,
            owner: app.owner,
            sourceCommit: commit === null ? null : (commit as VersionMetadata["sourceCommit"]),
            build,
            createdAt,
          },
        };
      }).pipe(Effect.withSpan("apps-host.deploy", { attributes: { "executor.app.id": app.id } }));
    const listMember = (
      deployment: ActiveDeployment,
      caller: CallerIdentity,
      member: string,
      within?: Duration.Duration,
    ) =>
      Effect.gen(function* () {
        if (deployment.mcp_path === null)
          return yield* new ListingFailed({ message: "The app has no MCP server to list." });
        const links = stampOf(yield* storage(memberLinks(deployment.app, caller.user.id)));
        const listStarted = yield* Clock.currentTimeMillis;
        const answer = listFrom(
          deployment.app,
          deployment.mcp_path,
          deployment.instructions,
          caller,
        );
        const listed = yield* within === undefined
          ? answer
          : Effect.timeoutOrElse(answer, {
              duration: within,
              orElse: () =>
                Effect.fail(
                  new ListingFailed({
                    message: `The app did not list its tools within ${Duration.format(within)}.`,
                  }),
                ),
            });
        const listMs = (yield* Clock.currentTimeMillis) - listStarted;
        const { serves } = listed;
        if (
          (serves?.prompts === true && declaresNone(deployment, "prompts")) ||
          (serves?.resources === true && declaresNone(deployment, "resources"))
        )
          yield* storage(recordServesByMember(deployment.id));
        const tools = listed.tools.slice(0, memberLimits.toolsPerList);
        const listedTotal = listed.tools.length > tools.length ? listed.tools.length : null;
        const content = memberListText({
          tools,
          instructions: listed.instructions,
          listedTotal,
          unavailable: listed.unavailable,
        });
        const bytes = new TextEncoder().encode(content).length;
        if (bytes > memberLimits.bytesPerList)
          return yield* new MemberListTooLarge({
            tools: tools.length,
            listed: listed.tools.length,
            bytes,
            toolsPerList: memberLimits.toolsPerList,
            bytesPerList: memberLimits.bytesPerList,
          });
        const digest = yield* sha256Hex(content);
        const listedAt = new Date(listStarted);
        const listing = yield* memberListing(deployment.id, digest);
        const indexStarted = listedAt.getTime();
        const known = yield* storage(listContentsExist(deployment.id, digest));
        const indexList = indexAt(
          {
            listing,
            owner: deployment.owner as OwnerId,
            app: AppId.make(deployment.app),
            version: VersionId.make(deployment.id),
            target: digest,
            at: listedAt.getTime(),
          },
          {
            catalog: { version: VersionId.make(deployment.id), accounts: noAccounts },
            items: tools
              .filter((tool) => visibleToModel(tool.ui))
              .map((tool) => ({
                ...tool,
                name: ToolName.make(tool.name),
                app: AppId.make(deployment.app),
                version: VersionId.make(deployment.id),
              })),
            routers: [],
          },
        ).pipe(
          withSql,
          Effect.mapError(() => new StorageError()),
        );
        if (!known) yield* indexList;
        const indexMs = (yield* Clock.currentTimeMillis) - indexStarted;
        const writeStarted = yield* Clock.currentTimeMillis;
        const written = yield* storage(
          writeMemberList({
            deployment: deployment.id,
            member,
            digest,
            tools,
            instructions: listed.instructions,
            unavailable: listed.unavailable,
            listedTotal,
            ttlMs: listed.ttlMs,
            bytes,
            listedAt,
            links,
          }),
        );
        if (known && written.newContents) {
          yield* indexList;
          if (!(yield* storage(listContentsExist(deployment.id, digest))))
            yield* options.toolSearch.dropListings([listing]);
        }
        const writeMs = (yield* Clock.currentTimeMillis) - writeStarted;
        yield* Effect.logInfo("A member's tool list was stored", {
          app: deployment.app,
          deployment: deployment.id,
          digest,
          tools: tools.length,
          listed: listed.tools.length,
          bytes,
          newContents: written.newContents,
          listMs,
          writeMs,
          indexMs,
        });
        const evicted = yield* storage(evictMemberLists(deployment.id, memberLimits));
        if (evicted.digests.length > 0 || evicted.members > 0) {
          yield* options.toolSearch.dropListings(
            yield* Effect.forEach(evicted.digests, (gone) => memberListing(deployment.id, gone)),
          );
          yield* Effect.logInfo("Member tool lists were evicted", {
            app: deployment.app,
            deployment: deployment.id,
            members: evicted.members,
            lists: evicted.digests.length,
          });
        }
        return {
          digest,
          listing,
          tools,
          instructions: listed.instructions,
          listedTotal,
          unavailable: listed.unavailable,
        };
      });
    const memberListings = new Map<
      string,
      Deferred.Deferred<MemberList, ListingFailed | MemberListTooLarge | StorageError>
    >();
    const callListingWait = Duration.seconds(10);
    const listMemberShared = (
      deployment: ActiveDeployment,
      caller: CallerIdentity,
      member: string,
      within?: Duration.Duration,
    ) =>
      Effect.gen(function* () {
        const whole = `${deployment.id}\u0000${member}`;
        const key = within === undefined ? whole : `${whole}\u0000call`;
        const shared = memberListings.get(whole) ?? memberListings.get(key);
        if (shared !== undefined) return yield* Deferred.await(shared);
        const done = yield* Deferred.make<
          MemberList,
          ListingFailed | MemberListTooLarge | StorageError
        >();
        memberListings.set(key, done);
        yield* background(
          Effect.asVoid(
            Deferred.complete(
              done,
              listMember(deployment, caller, member, within).pipe(
                Effect.ensuring(Effect.sync(() => memberListings.delete(key))),
              ),
            ),
          ).pipe(
            Effect.onInterrupt(() =>
              Deferred.fail(
                done,
                new ListingFailed({ message: "the listing was stopped before it finished" }),
              ),
            ),
          ),
        );
        return yield* Deferred.await(done);
      });
    const refreshInBackground = (
      deployment: ActiveDeployment,
      caller: CallerIdentity,
      member: string,
      refresh?: "in turn",
    ) => {
      const line = refresh === undefined ? undefined : relists;
      const work = Effect.gen(function* () {
        if (
          line !== undefined &&
          (yield* storage(readActive([deployment.app])))[0]?.id !== deployment.id
        )
          return;
        if (!(yield* storage(claimMemberRefresh(deployment.id, member, memberRefreshMs)))) return;
        yield* listMember(deployment, caller, member);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("A member's tool list could not be refreshed", {
            app: deployment.app,
            error: String(error),
          }),
        ),
      );
      return line === undefined
        ? orAfterAnswer(work, background(work))
        : line.inTurn(
            `${deployment.id}\u0000${member}`,
            Effect.andThen(hostAnswers(deployment.app), work),
          );
    };
    const touchInBackground = (deployment: ActiveDeployment, member: string, digest: string) =>
      background(
        storage(touchMemberList(deployment.id, member, digest)).pipe(
          Effect.asVoid,
          Effect.catch((error) =>
            Effect.logWarning("A member's tool list could not be marked as used", {
              app: deployment.app,
              error: String(error),
            }),
          ),
        ),
      );
    const memberList: ControlPlane["memberList"] = (deployment, caller, refresh) =>
      Effect.gen(function* () {
        const member = memberOf(caller);
        const stored = yield* storage(readMemberList(deployment.id, member));
        const links = yield* storage(memberLinks(deployment.app, caller.user.id));
        const now = yield* Clock.currentTimeMillis;
        if (
          stored !== undefined &&
          stored.links === stampOf(links) &&
          stored.unavailable === null
        ) {
          if (stored.touch_needed) yield* touchInBackground(deployment, member, stored.digest);
          const ttl = stored.ttl_ms ?? 0;
          const current = now < stored.listed_at.getTime() + listingFreshForMs(stored.ttl_ms);
          if (ttl <= 0 || current) {
            if (!current) yield* refreshInBackground(deployment, caller, member, refresh);
            return {
              digest: stored.digest,
              listing: yield* memberListing(deployment.id, stored.digest),
              tools: stored.tools,
              instructions: stored.instructions,
              listedTotal: stored.listed_total,
              unavailable: stored.unavailable,
            };
          }
        }
        return yield* listMemberShared(deployment, caller, member);
      }).pipe(
        Effect.withSpan("apps-host.member_list", {
          attributes: { "executor.app.id": deployment.app },
        }),
      );
    const memberTool: ControlPlane["memberTool"] = (deployment, caller, name) =>
      Effect.gen(function* () {
        const member = memberOf(caller);
        const row = yield* storage(readMemberTool(deployment.id, member, name));
        if (row === undefined) return undefined;
        const links = yield* storage(memberLinks(deployment.app, caller.user.id));
        if (row.links !== stampOf(links)) return undefined;
        if (row.touch_needed) yield* touchInBackground(deployment, member, row.digest);
        if (
          row.unavailable === null &&
          (yield* Clock.currentTimeMillis) <=
            row.listed_at.getTime() + listingFreshForMs(row.ttl_ms)
        )
          return row.tool;
        const { tool } = row;
        if (tool === undefined || !tool.readOnly || row.unavailable !== null) {
          yield* refreshInBackground(deployment, caller, member);
          return tool === undefined ? undefined : { ...tool, readOnly: false };
        }
        const relisted = yield* listMemberShared(deployment, caller, member, callListingWait).pipe(
          Effect.timeout(callListingWait),
          Effect.tapError((error) =>
            Effect.logWarning("A member's tool list could not be refreshed for a call", {
              app: deployment.app,
              error: String(error),
            }),
          ),
          Effect.isSuccess,
        );
        if (!relisted) return { ...tool, readOnly: false };
        const current = yield* storage(readMemberTool(deployment.id, member, name));
        const linksNow = yield* storage(memberLinks(deployment.app, caller.user.id));
        if (current?.tool === undefined || current.links !== stampOf(linksNow)) return undefined;
        return current.unavailable === null && current.listed_at > row.listed_at
          ? current.tool
          : { ...current.tool, readOnly: false };
      });
    const scope = yield* Effect.scope;
    const built = yield* Effect.context<never>();
    const background =
      options.background ??
      ((work: Effect.Effect<void>) =>
        Effect.asVoid(Effect.forkIn(Effect.setContext(work, built), scope)));
    const { afterAnswer } = options;
    const refreshAfterAnswer =
      afterAnswer === undefined ? undefined : makeRefreshLine(refreshLineLimits, afterAnswer.run);
    const orAfterAnswer = (refresh: Effect.Effect<void>, now: Effect.Effect<void>) =>
      afterAnswer === undefined || refreshAfterAnswer === undefined
        ? now
        : Effect.flatMap(afterAnswer.applies, (applies) =>
            applies ? refreshAfterAnswer(refresh) : now,
          );
    const freshenLater: ControlPlane["freshenLater"] = (app, known) => {
      const work = Effect.asVoid(freshen(app, known));
      return orAfterAnswer(work, background(work));
    };
    // external: workerd restarts in a second or two after it runs out of memory, and a listing sent meanwhile fails at once, so the whole line would fail with it.
    const hostAnswers = (app: string) =>
      Effect.flatMap(host, (running) => running.running(app)).pipe(
        Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
        Effect.ignore,
      );
    const relists =
      options.relistTurns === undefined
        ? undefined
        : yield* makeRelistTurns(options.relistTurns, background);
    const freshenInTurn: ControlPlane["freshenInTurn"] = (app, known) =>
      relists === undefined
        ? freshenLater(app, known)
        : Effect.flatMap(Clock.currentTimeMillis, (now) =>
            due(known, now)
              ? relists.inTurn(app, Effect.andThen(hostAnswers(app), freshen(app)))
              : Effect.void,
          );
    const sweep = (vendorSets: boolean) =>
      Effect.gen(function* () {
        const running = yield* host;
        const builds = yield* storage(liveBuilds);
        if (vendorSets)
          yield* running.pruneVendor(builds, options.storeGraceMs).pipe(
            Effect.tap((pruned) =>
              pruned.removed > 0
                ? Effect.logInfo("Removed unused vendor sets", pruned)
                : Effect.void,
            ),
            Effect.catch((error) =>
              Effect.logWarning("Unused vendor sets could not be removed", {
                error: String(error),
              }),
            ),
          );
        yield* running.pruneBuilds(builds, options.storeGraceMs ?? BUILD_GRACE_MS).pipe(
          Effect.tap((retired) =>
            retired.removed > 0
              ? Effect.logInfo("Removed builds no deployment uses", retired)
              : Effect.void,
          ),
          Effect.catch((error) =>
            Effect.logWarning("Builds no deployment uses could not be removed", {
              error: String(error),
            }),
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Unused vendor sets and builds could not be looked for", {
            error: String(error),
          }),
        ),
      );
    const prune = sweep(true);
    const plane: ControlPlane = {
      host,
      commandHint,
      reconcile,
      freshen,
      freshenLater,
      freshenInTurn,
      relist,
      memberList,
      memberTool,
      links: (app, user) => storage(memberLinks(app, user)),
      callTool:
        relists === undefined ? callTool : (...input) => relists.duringCall(callTool(...input)),
      approvals: {
        record: (row) => storage(recordApproval(row)),
        claim: (id) => storage(claimApproval(id)),
        read: (id) => storage(readApproval(id)),
      },
      questions: {
        record: (row) => storage(recordQuestion(row)),
        read: (id) => storage(readQuestion(id)),
        claim: (id) => storage(claimQuestion(id)),
      },
      freshenEachLater: (known) =>
        relists === undefined
          ? background(
              Effect.forEach(known, (deployment) => freshen(deployment.app, deployment), {
                concurrency: FRESHENED_AT_ONCE,
                discard: true,
              }),
            )
          : Effect.forEach(known, (deployment) => freshenInTurn(deployment.app, deployment), {
              discard: true,
            }),
      settingsChanged: (app) =>
        Effect.gen(function* () {
          yield* Effect.flatMap(host, (running) => running.restart(app));
          yield* storage(recordSettingsChange(app));
          yield* freshen(app);
        }),
      prune,
      active: (app) => storage(readActive([app])).pipe(Effect.map((rows) => rows[0])),
      activeAll: storage(readActive("all")),
      activeFor: (apps) =>
        apps.length === 0 ? Effect.succeed([]) : storage(readActive([...apps])),
      activeIdsFor: (apps) =>
        apps.length === 0 ? Effect.succeed([]) : storage(readActiveIds([...apps])),
      activeIdsOwnedBy: (owner) => storage(readActiveIdsOwnedBy(owner)),
      tools: (deployment, names) => storage(readListedTools(deployment.id, names)),
      tool: (deployment, name) => storage(readListedTool(deployment.id, name)),
      skills: (deployment) => storage(readSkills(deployment.id)),
      pageTools: (apps) =>
        apps !== "all" && apps.length === 0
          ? Effect.succeed([])
          : storage(readPageTools(apps === "all" ? "all" : [...apps])),
      deploy,
      remove: (app) =>
        Effect.flatMap(host, (running) => running.remove(app)).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              "An app could not be removed; it is kept for the removal to be tried again",
              { app, reason: error.message },
            ),
          ),
          Effect.mapError(() => new StorageError()),
        ),
      removing: (apps) => storage(readRemoving(apps)),
      forgetPages,
      swept: background(Effect.asVoid(sweep(false))),
      mcp,
      identity: options.identity,
      pages: options.pages,
    };
    return plane;
  });
