import type { PagingStalled } from "@executor-js/utils/paging";
import { withRequestLookups } from "@executor-js/apps-host/portable";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { CurrentUsage } from "../contracts/product-analytics.ts";
import { grantAuthorization } from "@executor-js/mcp-auth";
import { GroupDatabase } from "../contracts/groups.ts";
import {
  AuthenticationUnavailable,
  CurrentUserId,
  CurrentUserProfile,
  callerSpanAttributes,
} from "../contracts/auth.ts";
import { recordAuthFailure } from "./auth-telemetry.ts";
import {
  restrictMcpBackend,
  grantRefusal,
  unrecordedRefusal,
  GrantForbidden,
  McpWhoami,
  requestedMcpAddress,
  namedApprovalMode,
  namedToolMode,
  grantToolMode,
  mcpResource,
  mcpResourceMetadataUrl,
  requestResourceOrigin,
  type ApprovalMode,
  type McpAddress,
  type ToolMode,
} from "@executor-js/mcp-auth";
import { hintsDirectCall } from "@executor-js/authorization";
import {
  defaultMcpLimits,
  ExpectedAppSlug,
  makeMcp,
  McpRequestAttributes,
  refusedMcpRequest,
  SlugHintStale,
  type McpBackend,
  type McpOptions,
  nativePageNotFound,
} from "@executor-js/mcp";

type NativeAppsOf = NonNullable<McpBackend<Error>["nativeApps"]>;
import { annotateSkillRead, executorIntro } from "@executor-js/app-templates/executor";
import { Cause, Clock, Context, Data, Effect, Exit, Option, Ref, Result, Schema } from "effect";
import {
  CacheHintBook,
  CachePrefetcher,
  ElicitationFailed,
  InFlightCachePrefetch,
  InvocationPrefetch,
  PrefetchHost,
  cacheHintKey,
  invocationEntries,
  sameAccounts,
  type AppAccounts,
  type AppId,
} from "@executor-js/sdk/core";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  CurrentMcpGrant,
  CurrentMcpSession,
  McpAuthentication,
  McpBackendExtension,
  type McpBackendExtender,
  McpAccess,
  McpOAuthServer,
  McpUnauthorized,
} from "../contracts/mcp.ts";
import { CurrentOrganization, OrganizationReference } from "../contracts/organization.ts";
import {
  CallStateCache,
  ConcurrentStatements,
  HostedBackground,
  HostedExecutor,
  SlugHintCache,
  StatementBatch,
  statementGroup,
  type CallState,
} from "../contracts/executor.ts";
import {
  connectionCheckMaxAgeMillis,
  CurrentListedConnection,
  type ListedConnection,
  sharedReadTriesMillis,
} from "../contracts/skills.ts";
import { within } from "@executor-js/utils/within";
import { FoldReadAhead, readSelection, SelectionReadAhead } from "./access.ts";
import { callerAccounts } from "./app-accounts.ts";
import { resourceAuthorityForLinks } from "./resource-policy.ts";
import {
  callerReads,
  CurrentCallerReads,
  SharedCallReads,
  SharedListReads,
  sharingServedApps,
} from "./shared-reads.ts";
import { BearerHashes, SharedOAuthRows, type OAuthRows } from "./bearer-access.ts";
import { hostedMcpBackend } from "./mcp.ts";
import { patGrantOf } from "./pat-grants.ts";
import { CurrentToolCallLogBatch, makeToolCallLogBatch } from "./tool-call-log.ts";

type HostedBackend = Effect.Success<typeof hostedMcpBackend>;
type RequestError =
  | GrantForbidden
  | PagingStalled
  | SlugHintStale
  | Effect.Error<ReturnType<HostedBackend[keyof HostedBackend]>>
  | Effect.Error<ReturnType<McpAuthentication["Service"]["authenticate"]>>;
const unavailable = () => Effect.fail(new McpUnauthorized());
const callStateLimit = 256;
const accountsKey = (accounts: AppAccounts | undefined) => [
  accounts?.user === undefined,
  (accounts === undefined ? [] : invocationEntries(accounts))
    .filter(([, ids]) => ids.length > 0)
    .map(([slot, ids]) => [slot, [...new Set(ids)].sort()] as const)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
];
const unreadFold = (fold: Effect.Success<typeof FoldReadAhead>) =>
  fold !== undefined &&
  Exit.isFailure(fold.result) &&
  Cause.findErrorOption(fold.result.cause).pipe(
    Option.exists((error) => error._tag === "StorageError"),
  );
class ReadUnanswered<Sent> extends Data.TaggedError("ReadUnanswered")<{
  readonly sent: Sent;
}> {}
const RequestCaller = Context.Reference<string | undefined>("hosted/McpRequestCaller", {
  defaultValue: () => undefined,
});
const requestCaller = Effect.flatMap(RequestCaller, (caller) =>
  caller === undefined
    ? Effect.die("MCP request has no authenticated caller")
    : Effect.succeed(caller),
);
const RequestPolicy = Context.Reference<unknown>("hosted/McpRequestPolicy", {
  defaultValue: () => undefined,
});
const RequestBackend = Context.Reference<McpBackend<RequestError>>("hosted/McpRequestBackend", {
  defaultValue: () => ({
    listSkills: unavailable,
    bundleSkills: unavailable,
    readSkill: unavailable,
    openSkill: unavailable,
    listApps: unavailable,
    listAccounts: unavailable,
    listTools: unavailable,
    searchableTools: unavailable,
    searchTools: unavailable,
    callTool: unavailable,
    resumeInvocation: unavailable,
    authorizeElicitation: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
    findEventSubscription: unavailable,
    subscribeEvent: unavailable,
    unsubscribeEvent: unavailable,
  }),
});
type AuthenticationError = Effect.Error<ReturnType<McpAuthentication["Service"]["authenticate"]>>;
interface Speculation {
  readonly authenticate: Effect.Effect<McpAccess, AuthenticationError>;
  readonly verified: () => boolean;
}
const CurrentSpeculation = Context.Reference<Speculation | undefined>("hosted/McpSpeculation", {
  defaultValue: () => undefined,
});
const RequestGate = Context.Reference<Effect.Effect<void, RequestError> | undefined>(
  "hosted/McpRequestGate",
  { defaultValue: () => undefined },
);
const gated = <A, E>(use: (backend: McpBackend<RequestError>) => Effect.Effect<A, E>) =>
  Effect.flatMap(Effect.zip(RequestGate, RequestBackend), ([gate, backend]) =>
    gate === undefined
      ? use(backend)
      : Effect.andThen(
          gate,
          Effect.suspend(() => use(backend)),
        ),
  );
const RequestMode = Context.Reference<ApprovalMode | undefined>("hosted/McpRequestMode", {
  defaultValue: () => undefined,
});
const RequestToolMode = Context.Reference<ToolMode | undefined>("hosted/McpRequestToolMode", {
  defaultValue: () => undefined,
});
const requestToolMode = Effect.flatMap(RequestToolMode, (mode) =>
  mode === undefined
    ? Effect.die("MCP request has no authenticated tool mode")
    : Effect.succeed(mode),
);
const namedSettings = (url: URL) => ({
  mode: namedApprovalMode(url),
  toolMode: namedToolMode(url),
  connection: requestedMcpAddress(url)?.connection,
});
const RequestPartition = Context.Reference<string | undefined>("hosted/McpRequestPartition", {
  defaultValue: () => undefined,
});
const requestPartition = Effect.flatMap(RequestPartition, (organization) =>
  organization === undefined
    ? Effect.die("MCP request has no organization")
    : Effect.succeed(organization),
);
const requestMode = Effect.flatMap(RequestMode, (mode) =>
  mode === undefined
    ? Effect.die("MCP request has no authenticated approval mode")
    : Effect.succeed(mode),
);
const RequestApprovalUrl = Context.Reference<
  ((address: import("@executor-js/mcp/browser").BrowserApprovalAddress) => string) | undefined
>("hosted/McpApprovalUrl", { defaultValue: () => undefined });
const requestBackend = (appsHost: boolean): McpBackend<RequestError> => ({
  listSkills: (input, options) => gated((backend) => backend.listSkills(input, options)),
  bundleSkills: (input, options) => gated((backend) => backend.bundleSkills(input, options)),
  readSkill: (input) => gated((backend) => backend.readSkill(input)),
  openSkill: (input, choose) => gated((backend) => backend.openSkill(input, choose)),
  authorizeElicitation: (input) =>
    Effect.flatMap(RequestBackend, (backend) => backend.authorizeElicitation(input)),
  listApps: (input) => gated((backend) => backend.listApps(input)),
  listAccounts: (input) => gated((backend) => backend.listAccounts(input)),
  listTools: (input, options) => gated((backend) => backend.listTools(input, options)),
  searchableTools: (input, options) => gated((backend) => backend.searchableTools(input, options)),
  searchTools: (input) => gated((backend) => backend.searchTools(input)),
  callTool: (input, options) =>
    Effect.flatMap(RequestBackend, (backend) => backend.callTool(input, options)),
  resolvesCallAccounts: (app) =>
    Effect.flatMap(
      RequestBackend,
      (backend) => backend.resolvesCallAccounts?.(app) ?? Effect.succeed(false),
    ),
  hintAppBySlug: (slug) =>
    Effect.flatMap(
      RequestBackend,
      (backend) => backend.hintAppBySlug?.(slug) ?? Effect.succeed(undefined),
    ),
  eventDefinitions: () => gated((backend) => backend.eventDefinitions?.() ?? Effect.succeed([])),
  ...(appsHost
    ? {
        describeTool: (
          input: Parameters<NonNullable<McpBackend<RequestError>["describeTool"]>>[0],
        ) => gated((backend) => backend.describeTool?.(input) ?? Effect.succeed(undefined)),
        acceptsUnlistedTools: (
          app: Parameters<NonNullable<McpBackend<RequestError>["acceptsUnlistedTools"]>>[0],
        ) =>
          Effect.flatMap(
            RequestBackend,
            (backend) => backend.acceptsUnlistedTools?.(app) ?? Effect.succeed(false),
          ),
        nativeApps: {
          declared: gated((backend) => backend.nativeApps?.declared ?? Effect.succeed([])),
          visible: gated(
            (backend) => backend.nativeApps?.visible ?? Effect.succeed(new Set<string>()),
          ),
          readPage: (input: { readonly slug: string; readonly uri: string }) =>
            gated(
              (backend) =>
                backend.nativeApps?.readPage(input) ?? Effect.succeed(nativePageNotFound),
            ),
          served: gated((backend) => backend.nativeApps?.served ?? Effect.succeed([])),
          resources: gated((backend) => backend.nativeApps?.resources ?? Effect.succeed([])),
          resourceTemplates: gated(
            (backend) => backend.nativeApps?.resourceTemplates ?? Effect.succeed([]),
          ),
          prompts: gated((backend) => backend.nativeApps?.prompts ?? Effect.succeed([])),
          readResource: (input: Parameters<NativeAppsOf["readResource"]>[0]) =>
            gated(
              (backend) => backend.nativeApps?.readResource(input) ?? Effect.succeed(undefined),
            ),
          getPrompt: (input: Parameters<NativeAppsOf["getPrompt"]>[0]) =>
            gated((backend) => backend.nativeApps?.getPrompt(input) ?? Effect.succeed(undefined)),
          complete: (input: Parameters<NativeAppsOf["complete"]>[0]) =>
            gated((backend) => backend.nativeApps?.complete(input) ?? Effect.succeed(undefined)),
        },
      }
    : {}),
  resumeLostQuestion: (caller, requestId) =>
    gated(
      (backend) => backend.resumeLostQuestion?.(caller, requestId) ?? Effect.succeed(undefined),
    ),
  resumeInvocation: (request, response, options) =>
    gated((backend) => backend.resumeInvocation(request, response, options)),
  findEventSubscription: (key) => gated((backend) => backend.findEventSubscription(key)),
  subscribeEvent: (input) => gated((backend) => backend.subscribeEvent(input)),
  unsubscribeEvent: (input) => gated((backend) => backend.unsubscribeEvent(input)),
});

export const makeHostedMcp = (
  appsHost: boolean,
  beforeExecute?: McpOptions["beforeExecute"],
  limits: McpOptions["limits"] = defaultMcpLimits,
  sessions?: McpOptions["sessions"],
  interactions?: McpOptions["interactions"],
  maxSessions?: McpOptions["maxSessions"],
) =>
  makeMcp({
    backend: requestBackend(appsHost),
    ...(beforeExecute === undefined ? {} : { beforeExecute }),
    ...(sessions === undefined ? {} : { sessions }),
    ...(interactions === undefined ? {} : { interactions }),
    ...(maxSessions === undefined ? {} : { maxSessions }),
    caller: requestCaller,
    permissions: Effect.map(RequestPolicy, (policy) => JSON.stringify(policy)),
    mode: requestMode,
    toolMode: requestToolMode,
    ...(appsHost ? { partition: requestPartition } : {}),
    instructions: executorIntro,
    limits,
    annotateSkillRead,
    browser: {
      url: (address) =>
        Effect.flatMap(RequestApprovalUrl, (url) =>
          url === undefined
            ? Effect.die("Browser approval URL requires an authenticated MCP request")
            : Effect.succeed(url(address)),
        ),
    },
  }).pipe(Effect.orDie);

export const requestedMcpOrganization = (url: URL): OrganizationReference | undefined => {
  const match = /^\/org\/([^/]+)\/mcp$/.exec(url.pathname);
  if (match === null) return undefined;
  const reference = Schema.decodeUnknownOption(OrganizationReference)(
    decodeURIComponent(match[1] ?? ""),
  );
  return Option.getOrUndefined(reference);
};

export const mcpAccessRefusal = (access: McpAccess, address: McpAddress) =>
  grantRefusal(access.grant) ??
  (Option.isSome(patGrantOf(access.grant.id)) ? unrecordedRefusal(address) : undefined);

export const mcpSessionKey = ({ userId, clientId, access, grant }: McpAccess) =>
  JSON.stringify([userId, clientId, access.organization, grant.id]);

const requestedBackend: Effect.Effect<
  McpBackend<RequestError>,
  Effect.Error<typeof hostedMcpBackend>,
  Effect.Services<typeof hostedMcpBackend>
> = hostedMcpBackend;

export const dispatchHostedMcp = <E, R>(
  access: McpAccess,
  address: McpAddress,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  appsHost: boolean,
) =>
  Effect.gen(function* () {
    const began = yield* Clock.currentTimeMillis;
    const authentication = yield* McpAuthentication;
    const speculation = yield* CurrentSpeculation;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const session = request.headers["mcp-session-id"];
    const shared = yield* SharedListReads;
    const versioned = new Set<AppId>();
    const notingVersions =
      (extend: McpBackendExtender | undefined): McpBackendExtender =>
      (stored, request) => {
        const noted = {
          ...stored,
          listApps: (input: Parameters<typeof stored.listApps>[0]) =>
            stored.listApps(input).pipe(
              Effect.tap((apps) =>
                Effect.sync(() => {
                  for (const app of apps)
                    if (app.activeVersion === null) versioned.delete(app.id);
                    else versioned.add(app.id);
                }),
              ),
            ),
        };
        return extend === undefined ? noted : extend(noted, request);
      };
    const scoped = (fresh: McpAccess) =>
      Effect.gen(function* () {
        const refusal = mcpAccessRefusal(fresh, address);
        if (refusal !== undefined) return yield* new GrantForbidden({ refusal });
        const reads =
          shared === undefined ? yield* CurrentCallerReads : callerReads(shared, fresh, address);
        const backend = yield* sharingServedApps(requestedBackend, reads).pipe(
          Effect.provideService(CurrentOrganization, fresh.access),
          Effect.provideService(CurrentPolicy, grantAuthorization(fresh.grant.policy)),
          Effect.provideService(CurrentUserId, fresh.userId),
          Effect.provideService(CurrentUserProfile, fresh.user),
          Effect.provideService(CurrentMcpGrant, fresh.grant.id),
          Effect.provideService(CurrentMcpSession, session),
          Effect.provideService(McpBackendExtension, notingVersions(yield* McpBackendExtension)),
        );
        return restrictMcpBackend<RequestError, never>(backend, Effect.succeed(fresh.grant));
      });
    const scope = yield* Effect.result(scoped(access));
    if (Result.isFailure(scope)) return yield* refusedMcpRequest(scope.failure);
    const backend = scope.success;
    const services = yield* Effect.context<HostedExecutor | GroupDatabase>().pipe(
      Effect.map(Context.pick(HostedExecutor, GroupDatabase)),
      Effect.map(Context.add(HostedBackground, yield* HostedBackground)),
      Effect.map(Context.add(McpBackendExtension, yield* McpBackendExtension)),
    );
    const headers = new Headers(request.headers);
    headers.delete("x-executor-organization");
    const caller = callerSpanAttributes(access.access.organization, access.userId);
    yield* Effect.annotateCurrentSpan(caller);
    const named = namedSettings(new URL(request.url, authentication.origin));
    const authenticated = Effect.annotateCurrentSpan(caller).pipe(
      Effect.andThen(
        (
          speculation?.authenticate ??
          authentication.authenticate(headers, named, access.access.organization)
        ).pipe(Effect.annotateSpans(caller)),
      ),
    );
    const authenticate = authenticated.pipe(
      Effect.flatMap(scoped),
      Effect.provideContext(services),
    );
    const firstUse = yield* Ref.make<McpBackend<RequestError> | undefined>(
      speculation === undefined ? backend : undefined,
    );
    const current = Effect.flatMap(Ref.getAndSet(firstUse, undefined), (fresh) =>
      fresh === undefined ? authenticate : Effect.succeed(fresh),
    );
    let checked: { readonly at: number; readonly unchanged: Effect.Effect<boolean | undefined> } = {
      at: began,
      unchanged: Effect.succeed(true),
    };
    const unchangedNow = Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      const unchanged = yield* Effect.match(authenticated, {
        onSuccess: (fresh) => sameAccess(fresh, access),
        onFailure: () => false,
      });
      checked = { at, unchanged: Effect.succeed(unchanged) };
      return unchanged;
    });
    const listed: ListedConnection = {
      unchangedNow,
      unchangedLately: Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        if (at - checked.at >= connectionCheckMaxAgeMillis)
          checked = {
            at,
            unchanged: yield* Effect.cached(within(unchangedNow, sharedReadTriesMillis)),
          };
        return (yield* checked.unchanged) === true;
      }),
    };
    const gate =
      speculation === undefined
        ? undefined
        : Effect.suspend(() =>
            speculation.verified()
              ? Effect.void
              : Effect.flatMap(authenticate, (fresh) => Ref.set(firstUse, fresh)),
          );
    const readAhead = (app: AppId) =>
      Effect.flatten(HostedExecutor).pipe(
        Effect.flatMap((executor) => readSelection(executor, access.access.owner, app)),
        Effect.provideContext(services),
        Effect.exit,
        Effect.map((read) => (Exit.isSuccess(read) ? read.value : undefined)),
      );
    const readsOwnToken = Option.isSome(patGrantOf(access.grant.id));
    let callerKey: string | undefined;
    const checkedAgain = Effect.andThen(Ref.set(firstUse, undefined), authenticate);
    const batchedCall = (
      batch: NonNullable<Effect.Success<typeof StatementBatch>>,
      cache: NonNullable<Effect.Success<typeof CallStateCache>>,
      input: Parameters<McpBackend<RequestError>["callTool"]>[0],
      options: Parameters<McpBackend<RequestError>["callTool"]>[1],
    ) =>
      Effect.gen(function* () {
        const executor = yield* Effect.flatten(HostedExecutor).pipe(
          Effect.provideContext(services),
        );
        const owner = access.access.owner;
        const organization = access.access.organization;
        const key = JSON.stringify([mcpSessionKey(access), input.app, accountsKey(input.accounts)]);
        const shared = yield* SharedCallReads;
        const round = (known: CallState | undefined, first: boolean) => {
          const sdk = executor[PrefetchHost].invocation({ app: input.app, owner, known });
          const send = (signIn: typeof current, rows?: OAuthRows) =>
            Effect.gen(function* () {
              let recheck: Exit.Exit<
                Effect.Success<typeof current>,
                Effect.Error<typeof current>
              > = Exit.die("unreachable");
              let fold: Effect.Success<typeof FoldReadAhead>;
              const leaves: Array<Effect.Effect<unknown>> = [
                ...(first
                  ? [
                      Effect.exit(signIn).pipe(
                        Effect.provideService(SharedOAuthRows, rows),
                        Effect.map((exit) => {
                          recheck = exit;
                        }),
                      ),
                    ]
                  : []),
                ...sdk.leaves.map((leaf) =>
                  Effect.provideService(leaf, CurrentUserId, access.userId),
                ),
              ];
              if (first)
                leaves.push(
                  Effect.exit(
                    resourceAuthorityForLinks(organization, access.userId, input.app),
                  ).pipe(
                    Effect.map((result) => {
                      fold = { organization, user: access.userId, app: input.app, result };
                    }),
                    Effect.provideContext(services),
                  ),
                );
              yield* batch(leaves, { outside: 0 });
              return { sdk, rows, recheck, fold, read: yield* sdk.take };
            });
          if (shared === undefined || readsOwnToken) return send(current);
          const together = Effect.suspend(() => send(checkedAgain, new Map())).pipe(
            Effect.filterOrFail(
              ({ fold, read }) =>
                !read.failed &&
                read.app !== undefined &&
                (!first || (fold !== undefined && !unreadFold(fold))),
              (sent) => new ReadUnanswered({ sent }),
            ),
          );
          callerKey ??= JSON.stringify([access, address, session ?? null]);
          const asked = JSON.stringify([input.version, input.accounts, first, sdk.key]);
          return shared.share(`${callerKey}\n${asked}`, send(current), together).pipe(
            Effect.catchTag("ReadUnanswered", ({ sent }) => Effect.succeed(sent)),
            Effect.flatMap((sent) =>
              sent.sdk === sdk
                ? Effect.succeed(sent)
                : Effect.gen(function* () {
                    const recheck = first
                      ? yield* Effect.exit(checkedAgain).pipe(
                          Effect.provideService(SharedOAuthRows, sent.rows),
                        )
                      : sent.recheck;
                    return { ...sent, recheck, read: yield* sent.sdk.take };
                  }),
            ),
          );
        };
        type Read = Effect.Success<ReturnType<typeof round>>["read"];
        const resolvedAccounts = (read: Read) =>
          read.app === undefined ||
          Result.isFailure(read.app) ||
          fold === undefined ||
          Exit.isFailure(fold.result) ||
          !fold.result.value.access.canUse
            ? Effect.succeed(undefined)
            : callerAccounts(read.app.success, fold.result.value.accounts).pipe(
                Effect.provideService(CurrentPolicy, grantAuthorization(access.grant.policy)),
                Effect.provideService(CurrentUserId, access.userId),
                Effect.provideContext(services),
                Effect.option,
                Effect.map(Option.getOrUndefined),
              );
        const expectedSlug = yield* ExpectedAppSlug;
        const slugHints = yield* SlugHintCache;
        const slugKey =
          expectedSlug === undefined
            ? undefined
            : JSON.stringify([mcpSessionKey(access), expectedSlug]);
        const known = cache.get(key);
        const hintBook = yield* CacheHintBook;
        const prefetcher = yield* CachePrefetcher;
        const rememberedCache =
          hintBook === undefined
            ? undefined
            : hintBook.recall(
                cacheHintKey(input.app, known?.accounts ?? input.accounts, input.tool),
              );
        const cachePrefetchFiber =
          prefetcher === undefined || rememberedCache === undefined
            ? undefined
            : yield* Effect.forkChild(
                prefetcher
                  .prefetch(input.app, rememberedCache.namespace, rememberedCache)
                  .pipe(Effect.withSpan("sdk.cache.prefetch")),
              );
        const { fold, recheck, ...checks } = yield* round(known, true);
        let { read } = checks;
        let rounds = 1;
        const authorized = yield* recheck;
        const foldUnread = unreadFold(fold);
        const failed = read.failed || foldUnread;
        const hasValidSlug = (target: typeof read, targetFailed: boolean) =>
          !targetFailed &&
          target.app !== undefined &&
          Result.isSuccess(target.app) &&
          target.app.success.slug === expectedSlug &&
          target.app.success.activeVersion !== null &&
          fold !== undefined &&
          Exit.isSuccess(fold.result) &&
          fold.result.value.access.canUse;
        const staleSlug = (slug: string, target: typeof read, targetFailed: boolean) =>
          Effect.gen(function* () {
            const unread =
              fold === undefined ||
              foldUnread ||
              target.app === undefined ||
              (Result.isFailure(target.app) && target.app.failure._tag === "StorageError");
            if (!unread && slugKey !== undefined && slugHints?.get(slugKey)?.id === input.app)
              slugHints.delete(slugKey);
            yield* Effect.annotateCurrentSpan({
              "executor.mcp.slug_hint": "stale",
              "executor.mcp.call.batches": rounds,
              "executor.mcp.call.batch_discarded": targetFailed,
            });
            return yield* new SlugHintStale({ slug });
          });
        if (expectedSlug !== undefined && !hasValidSlug(read, failed))
          return yield* staleSlug(expectedSlug, read, failed);
        const live = yield* resolvedAccounts(read);
        if (live !== undefined && (known === undefined || !sameAccounts(known.accounts, live))) {
          ({ read } = yield* round({ accounts: live, hint: read.hint }, false));
          rounds = 2;
        }
        const secondFailed = read.failed || foldUnread;
        if (expectedSlug !== undefined && rounds === 2 && !hasValidSlug(read, secondFailed))
          return yield* staleSlug(expectedSlug, read, secondFailed);
        if (!secondFailed) {
          cache.delete(key);
          if (live !== undefined) {
            cache.set(key, { accounts: live, hint: read.hint });
            if (cache.size > callStateLimit) cache.delete(cache.keys().next().value!);
          }
          if (
            slugHints !== undefined &&
            slugKey !== undefined &&
            read.app !== undefined &&
            Result.isSuccess(read.app) &&
            read.app.success.activeVersion !== null &&
            read.app.success.slug === expectedSlug
          ) {
            const currentApp = read.app.success;
            slugHints.delete(slugKey);
            slugHints.set(slugKey, {
              id: currentApp.id,
              name: currentApp.name,
              slug: currentApp.slug,
              activeVersion: currentApp.activeVersion,
            });
            if (slugHints.size > callStateLimit) slugHints.delete(slugHints.keys().next().value!);
          }
        }
        yield* Effect.annotateCurrentSpan({
          "executor.mcp.slug_hint": expectedSlug === undefined ? "none" : "hit",
          "executor.mcp.call.batches": rounds,
          "executor.mcp.call.batch_discarded": secondFailed,
        });
        if (secondFailed || read.app === undefined)
          return yield* authorized.callTool(input, options);
        return yield* authorized.callTool(input, options).pipe(
          Effect.provideService(SelectionReadAhead, {
            owner,
            app: input.app,
            current: read.app,
          }),
          Effect.provideService(FoldReadAhead, fold),
          Effect.provideService(InvocationPrefetch, read.invocation),
          Effect.provideService(InFlightCachePrefetch, cachePrefetchFiber),
        );
      });
    const sessionKey = mcpSessionKey(access);
    const grantPolicy = grantAuthorization(access.grant.policy);
    const authorized: McpBackend<RequestError> = {
      ...backend,
      listApps: (input) =>
        backend.listApps(input).pipe(
          Effect.tap((listed) =>
            Effect.gen(function* () {
              if (input?.ids !== undefined) return;
              const slugHints = yield* SlugHintCache;
              if (slugHints === undefined) return;
              const counts = new Map<string, number>();
              for (const app of listed) counts.set(app.slug, (counts.get(app.slug) ?? 0) + 1);
              for (const app of listed) {
                const k = JSON.stringify([sessionKey, app.slug]);
                slugHints.delete(k);
                if (
                  counts.get(app.slug) === 1 &&
                  versioned.has(app.id) &&
                  hintsDirectCall(grantPolicy, app.id)
                ) {
                  slugHints.set(k, {
                    id: app.id,
                    name: app.name,
                    slug: app.slug,
                    activeVersion: app.activeVersion,
                  });
                  if (slugHints.size > callStateLimit)
                    slugHints.delete(slugHints.keys().next().value!);
                }
              }
            }),
          ),
        ),
      hintAppBySlug: (slug) =>
        Effect.gen(function* () {
          const slugHints = yield* SlugHintCache;
          const batch = yield* StatementBatch;
          const cache = yield* CallStateCache;
          if (slugHints === undefined || batch === undefined || cache === undefined)
            return undefined;
          const hint = slugHints.get(JSON.stringify([sessionKey, slug]));
          return hint !== undefined && hintsDirectCall(grantPolicy, hint.id) ? hint : undefined;
        }),
      listSkills: (input, options) =>
        current.pipe(Effect.flatMap((fresh) => fresh.listSkills(input, options))),
      bundleSkills: (input, options) =>
        options?.listedTogether === undefined || speculation !== undefined
          ? current.pipe(Effect.flatMap((fresh) => fresh.bundleSkills(input, options)))
          : backend.bundleSkills(input, options).pipe(
              Effect.provideService(CurrentListedConnection, listed),
              Effect.catchTag("ReadSkillsAlone", () =>
                Effect.flatMap(authenticate, (fresh) => fresh.bundleSkills(input, options)),
              ),
            ),
      readSkill: (input) => current.pipe(Effect.flatMap((fresh) => fresh.readSkill(input))),
      openSkill: (input, choose) =>
        current.pipe(Effect.flatMap((fresh) => fresh.openSkill(input, choose))),

      authorizeElicitation: (input) =>
        current.pipe(
          Effect.flatMap((fresh) => fresh.authorizeElicitation(input)),
          Effect.catchTags({
            McpUnauthorized: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
            McpForbidden: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
            GrantForbidden: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
            AuthenticationUnavailable: () =>
              Effect.fail(new ElicitationFailed({ reason: "transport" })),
          }),
        ),
      callTool: (input, options) =>
        Effect.gen(function* () {
          if ((yield* ConcurrentStatements) === undefined)
            return yield* current.pipe(Effect.flatMap((fresh) => fresh.callTool(input, options)));
          const batch = yield* StatementBatch;
          const cache = yield* CallStateCache;
          if (batch !== undefined && cache !== undefined)
            return yield* batchedCall(batch, cache, input, options);
          const [fresh, read] = yield* Effect.all([current, readAhead(input.app)], {
            concurrency: "unbounded",
          });
          return yield* fresh
            .callTool(input, options)
            .pipe(Effect.provideService(SelectionReadAhead, read));
        }).pipe(statementGroup),
      resumeInvocation: (pending, response, options) =>
        current.pipe(Effect.flatMap((fresh) => fresh.resumeInvocation(pending, response, options))),
      subscribeEvent: (input) =>
        current.pipe(Effect.flatMap((fresh) => fresh.subscribeEvent(input))),
    };
    return yield* handler.pipe(
      appsHost ? withRequestLookups : (effect) => effect,
      Effect.provideService(RequestBackend, authorized),
      Effect.provideService(CurrentToolCallLogBatch, makeToolCallLogBatch()),
      Effect.provideService(RequestGate, gate),
      Effect.provideService(RequestApprovalUrl, (address) => {
        const url = new URL(`/mcp/approve/${address.requestId}`, authentication.origin);
        url.searchParams.set("sessionId", address.sessionId);
        url.searchParams.set("grantId", access.grant.id);
        return url.toString();
      }),
      Effect.provideService(RequestCaller, mcpSessionKey(access)),
      Effect.provideService(RequestPolicy, access.grant.policy),
      Effect.provideService(RequestPartition, access.access.organization),
      Effect.provideService(
        RequestMode,
        access.grant.target.kind === "mcp" ? access.grant.target.mode : undefined,
      ),
      Effect.provideService(
        RequestToolMode,
        access.grant.target.kind === "mcp" ? grantToolMode(access.grant.target) : undefined,
      ),
      Effect.provideService(McpRequestAttributes, caller),
      Effect.provideService(CurrentUsage, { source: "mcp", client_id: access.clientId }),
    );
  });

export const mcpChallenge = Effect.gen(function* () {
  const auth = yield* McpAuthentication;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const address = requestedMcpAddress(new URL(request.url, auth.origin));
  if (address === undefined) return invalidAddress;
  const headers = {
    "www-authenticate": `Bearer resource_metadata="${mcpResourceMetadataUrl(requestResourceOrigin(auth.resourceOrigins.mcp, request.headers.host), address)}", scope="mcp offline_access"`,
  };
  return openedInBrowser(request)
    ? HttpServerResponse.text(browserVisitPage(auth.origin), {
        status: 401,
        contentType: "text/html; charset=utf-8",
        headers: {
          ...headers,
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        },
      })
    : HttpServerResponse.empty({ status: 401, headers });
});

const openedInBrowser = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "GET" &&
  request.headers.authorization === undefined &&
  (request.headers.accept ?? "").includes("text/html");

const browserVisitPage = (origin: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><title>Executor MCP address</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">
<h1 style="font-size: 1.25rem">This address is for AI assistants</h1>
<p>Add it to an assistant such as Claude or ChatGPT to connect Executor. It does not open in a browser.</p>
<p>To sign in, manage your apps or see how to connect an assistant, <a href="${origin}">open Executor</a>.</p>
</body>
</html>
`;

const invalidAddress = HttpServerResponse.jsonUnsafe(
  { error: "Unsupported elicitation_mode, connection or tool_mode." },
  { status: 400 },
);

export const authenticatedMcp = <E, R>(
  handle: (
    access: McpAccess,
    address: McpAddress,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const auth = yield* McpAuthentication;
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined && request.headers.origin !== auth.origin)
      return yield* Effect.as(
        recordAuthFailure("origin_mismatch"),
        HttpServerResponse.empty({ status: 403 }),
      );
    const url = new URL(request.url, auth.origin);
    const address = requestedMcpAddress(url);
    if (address === undefined) return invalidAddress;
    const hashes = new Map<string, string>();
    const access = yield* Effect.result(
      auth.authenticate(
        new Headers(request.headers),
        namedSettings(url),
        requestedMcpOrganization(url),
      ),
    ).pipe(Effect.provideService(BearerHashes, hashes));
    if (Result.isSuccess(access))
      return yield* handle(access.success, address).pipe(
        Effect.provideService(BearerHashes, hashes),
      );
    if (access.failure._tag === "McpUnauthorized") return yield* mcpChallenge;
    return yield* refusedMcpRequest(access.failure);
  }).pipe(Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")));

export interface RememberedMcpAccess {
  readonly access: McpAccess;
  readonly binds: (fresh: McpAccess) => boolean;
  readonly remember: (fresh: McpAccess) => Effect.Effect<void>;
  readonly forget: Effect.Effect<void>;
}

type Verification =
  | { readonly _tag: "verified"; readonly access: McpAccess }
  | { readonly _tag: "changed" }
  | { readonly _tag: "refused"; readonly error: AuthenticationError };

const sameAccess = Schema.toEquivalence(McpAccess);

export const rememberedMcp = <E, R, E2, R2>(
  remembered: RememberedMcpAccess,
  handle: (
    access: McpAccess,
    address: McpAddress,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  sequential: Effect.Effect<HttpServerResponse.HttpServerResponse, E2, R2>,
) =>
  Effect.gen(function* () {
    const auth = yield* McpAuthentication;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, auth.origin);
    const address = requestedMcpAddress(url);
    if (
      (request.headers.origin !== undefined && request.headers.origin !== auth.origin) ||
      address === undefined
    )
      return yield* sequential;
    const buffered = yield* Effect.result(request.arrayBuffer);
    if (Result.isFailure(buffered)) return yield* sequential;
    const bytes = new Uint8Array(buffered.success);
    const replay = () => {
      const init: RequestInit = { method: request.method, headers: request.headers };
      if (bytes.byteLength > 0 && request.method !== "GET" && request.method !== "HEAD") {
        init.body = new Uint8Array(bytes);
      }
      return HttpServerRequest.fromWeb(new Request(url.href, init)).modify({
        url: request.url,
        headers: request.headers,
        remoteAddress: request.remoteAddress,
        peerAddress: request.peerAddress,
        ...(request.protocol === undefined ? {} : { protocol: request.protocol }),
      });
    };
    const hashes = new Map<string, string>();
    const checked: { outcome: Verification | undefined } = { outcome: undefined };
    let drifted = false;
    const settle = (next: Verification) => {
      if (checked.outcome === undefined) checked.outcome = next;
    };
    const authenticateFresh = auth
      .authenticate(new Headers(request.headers), namedSettings(url), requestedMcpOrganization(url))
      .pipe(Effect.provideService(BearerHashes, hashes));
    const live = Effect.suspend(() => {
      if (checked.outcome?._tag === "changed") return Effect.fail(new AuthenticationUnavailable());
      if (checked.outcome?._tag === "refused") return Effect.fail(checked.outcome.error);
      if (checked.outcome?._tag === "verified") {
        return authenticateFresh.pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              drifted = true;
            }).pipe(Effect.andThen(remembered.forget)),
          ),
          Effect.flatMap((fresh) => {
            if (sameAccess(fresh, remembered.access) && remembered.binds(fresh)) {
              return Effect.succeed(fresh);
            }
            drifted = true;
            return remembered.forget.pipe(
              Effect.andThen(Effect.fail(new AuthenticationUnavailable())),
            );
          }),
        );
      }
      return authenticateFresh.pipe(
        Effect.tapError((error) =>
          Effect.suspend(() => {
            settle({ _tag: "refused", error });
            if (checked.outcome?._tag === "verified") {
              drifted = true;
              return remembered.forget;
            }
            return Effect.void;
          }),
        ),
        Effect.flatMap((fresh) => {
          const current = checked.outcome;
          if (current?._tag === "changed") return Effect.fail(new AuthenticationUnavailable());
          if (current?._tag === "refused") return Effect.fail(current.error);
          if (sameAccess(fresh, remembered.access) && remembered.binds(fresh)) {
            settle({ _tag: "verified", access: fresh });
            return Effect.succeed(fresh);
          }
          if (current?._tag === "verified") {
            drifted = true;
            return remembered.forget.pipe(
              Effect.andThen(Effect.fail(new AuthenticationUnavailable())),
            );
          }
          settle({ _tag: "changed" });
          return Effect.fail(new AuthenticationUnavailable());
        }),
      );
    });
    const answered = yield* Effect.exit(
      handle(remembered.access, address).pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, replay()),
        Effect.provideService(CurrentSpeculation, {
          authenticate: live,
          verified: () => checked.outcome?._tag === "verified",
        }),
        Effect.provideService(BearerHashes, hashes),
      ),
    );
    if (checked.outcome === undefined) yield* Effect.exit(live);
    const outcome = checked.outcome;
    yield* Effect.annotateCurrentSpan("executor.mcp.access_hint", outcome?._tag ?? "unverified");
    if (outcome?._tag === "verified") {
      if (!drifted) yield* remembered.remember(outcome.access);
      return yield* answered;
    }
    yield* remembered.forget;
    if (outcome?._tag === "refused")
      return yield* outcome.error._tag === "McpUnauthorized"
        ? mcpChallenge
        : refusedMcpRequest(outcome.error);
    return yield* sequential.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, replay()),
    );
  }).pipe(Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")));

export const mcpWhoami = authenticatedMcp((access, address) =>
  Effect.gen(function* () {
    const refusal = mcpAccessRefusal(access, address);
    if (refusal !== undefined) return yield* refusedMcpRequest(new GrantForbidden({ refusal }));
    const auth = yield* McpAuthentication;
    return yield* auth.describe(access).pipe(
      Effect.map((described) =>
        HttpServerResponse.jsonUnsafe(Schema.encodeSync(McpWhoami)(described)),
      ),
      Effect.catchTags({
        McpUnauthorized: () => mcpChallenge,
        AuthenticationUnavailable: refusedMcpRequest,
      }),
    );
  }),
);

/** RFC 9728 resource metadata naming the authorization server's issuer. */
export const mcpProtectedResource = Effect.gen(function* () {
  const { issuer, resourceOrigins } = yield* McpAuthentication;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const resourceOrigin = requestResourceOrigin(resourceOrigins.mcp, request.headers.host);
  const address = requestedMcpAddress(new URL(request.url, resourceOrigin));
  if (address === undefined) return invalidAddress;
  return HttpServerResponse.jsonUnsafe({
    resource: mcpResource(resourceOrigin, address),
    authorization_servers: [issuer],
    scopes_supported: ["mcp", "offline_access"],
    bearer_methods_supported: ["header"],
    resource_name: "Executor",
  });
});
/** RFC 8414 authorization-server metadata from Better Auth. */
export const mcpAuthorizationServer = Effect.flatMap(
  McpOAuthServer,
  (server) => server.metadata,
).pipe(
  Effect.map(HttpServerResponse.jsonUnsafe),
  Effect.catchTag("AuthenticationUnavailable", () =>
    Effect.succeed(HttpServerResponse.empty({ status: 503 })),
  ),
);
