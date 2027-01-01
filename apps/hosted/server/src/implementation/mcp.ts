import { CurrentCallerReads } from "./shared-reads.ts";
import { declaredEventTypes } from "@executor-js/apps-host/portable";
import { CurrentPolicy } from "../contracts/authorization.ts";
import {
  CurrentUsage,
  observeProductOperation,
  traceProductRead,
} from "../contracts/product-analytics.ts";
import { McpSchema } from "effect/ai";
import {
  authorizeApp,
  authorizeSavedTool,
  authorizeTool,
  userAccountIds,
} from "./authorization.ts";
import {
  callerAccounts,
  callerLinkedAccounts,
  linkedAccounts,
  permittedLinks,
  requiredAccounts,
  type RequiredAccounts,
} from "./app-accounts.ts";
import { GrantForbidden, policyPins, untargetedLinkRefusal } from "@executor-js/mcp-auth";
import { permitsApp, permittedAppIds, permittedToolAppIds } from "@executor-js/authorization";
import { GroupDatabase } from "../contracts/groups.ts";
import { CurrentUserId, CurrentUserProfile } from "../contracts/auth.ts";
import {
  policyDatabase,
  resourceAuthorityForAppsWithLinks,
  visibleApps,
  requireAppAccess,
} from "./resource-policy.ts";
import {
  AppAccountsChanged,
  CurrentMcpExecution,
  CurrentUsedAccounts,
  ToolCallRecorded,
  type McpBackend,
} from "@executor-js/mcp";
import {
  AccountRequired,
  AppListHost,
  AppNotFound,
  ElicitationFailed,
  EventNotFound,
  InvocationSelection,
  linkedRequirements,
  PrefetchHost,
  sameAccounts,
  SearchablePrefetch,
  StorageError,
  AccountId,
  type AppAccounts,
  type AppId,
  type ListedApp,
  type ToolCallResult,
  type ToolInvocationOptions,
  type VersionId,
} from "@executor-js/sdk/core";
import { Array as Arr, Context, Effect, Exit, Option, Result, Schema } from "effect";
import {
  checkedToolCall,
  currentOwner,
  pinnedActiveVersion,
  checkInvocationAccounts,
  selectedAppFrom,
  usableAppWithLinks,
  FoldReadAhead,
  SelectionReadAhead,
} from "./access.ts";
import { ConcurrentStatements, HostedBackground, HostedExecutor } from "../contracts/executor.ts";
import { CurrentOrganization, OrganizationForbidden } from "../contracts/organization.ts";
import {
  CurrentMcpGrant,
  CurrentMcpSession,
  IssuedMcpSessionId,
  McpBackendExtension,
} from "../contracts/mcp.ts";
import type { ToolCallCaller } from "../contracts/tool-call-log.ts";
import { loggedToolCall, loggedToolResume, recordCallDetails } from "./tool-call-log.ts";
import { patGrantOf } from "./pat-grants.ts";
import { listTools, searchableTools, searchTools } from "./tools.ts";
import { listAppSkills, openAppSkill, readAppSkill } from "./skills.ts";
import { skillListings } from "./skill-listings.ts";
import { CurrentListedConnection, ReadSkillsAlone } from "../contracts/skills.ts";

const requestClient = Effect.map(Effect.serviceOption(McpSchema.McpRequestContext), (request) =>
  Option.flatMapNullishOr(request, (context) => context.clientInfo),
);

export const hostedMcpBackend = Effect.gen(function* () {
  const organization = yield* CurrentOrganization;
  const policy = yield* CurrentPolicy;
  const sdk = yield* HostedExecutor;
  const database = yield* GroupDatabase;
  const user = yield* CurrentUserId;
  const profile = yield* CurrentUserProfile;
  const grant = yield* CurrentMcpGrant;
  const session = yield* CurrentMcpSession;
  const background = yield* HostedBackground;
  const caller = Effect.fn(function* (execution: string | undefined) {
    if (grant === undefined) return undefined;
    const pat = patGrantOf(grant);
    const initialized = Option.isSome(yield* Effect.serviceOption(McpSchema.McpServerClient));
    const issued = initialized && Schema.is(IssuedMcpSessionId)(session) ? session : undefined;
    const logged: ToolCallCaller = {
      ...(Option.isSome(pat)
        ? { source: "api-key", sourceId: pat.value.token }
        : { source: "agent", sourceId: grant }),
      session: issued,
      execution,
    };
    return logged;
  });
  const context = Context.make(CurrentOrganization, organization).pipe(
    Context.add(HostedExecutor, sdk),
    Context.add(CurrentPolicy, policy),
    Context.add(GroupDatabase, database),
    Context.add(CurrentUserId, user),
    Context.add(CurrentUserProfile, profile),
    Context.add(HostedBackground, background),
  );
  const observe = <A, E, R>(
    operation: string,
    work: Effect.Effect<A, E, R>,
    kind: "read" | "operation" = "operation",
  ) =>
    Effect.gen(function* () {
      const current = yield* CurrentUsage;
      const client = yield* requestClient;
      const properties = { area: "mcp", operation };
      return yield* (
        kind === "read"
          ? traceProductRead(properties, work)
          : observeProductOperation(properties, work)
      ).pipe(
        Effect.provideService(CurrentUsage, {
          ...current,
          source: "mcp",
          ...(Option.isSome(client) ? { client_name: client.value.name.slice(0, 100) } : {}),
        }),
        Effect.provideContext(context),
      );
    });
  const refusedElicitations = new Set<AppId>();
  const appIds = permittedAppIds(policy);
  const toolAppIds = permittedToolAppIds(policy);
  const sameAppIds =
    appIds === toolAppIds ||
    (appIds !== undefined &&
      toolAppIds !== undefined &&
      appIds.length === toolAppIds.length &&
      appIds.every((id, index) => id === toolAppIds[index]));
  const { share } = yield* CurrentCallerReads;
  const sharedApps = (name: string, ids: typeof appIds) => {
    const read = Effect.flatMap(sdk, (executor) =>
      executor[AppListHost]
        .list({ ids, owner: organization.owner })
        .pipe(Effect.flatMap(visibleApps)),
    ).pipe(Effect.provideContext(context));
    return { read, cached: Effect.cached(share(name, read, read)) };
  };
  const { read: readApps, cached: cachedApps } = sharedApps("discoveryApps", appIds);
  const discoveryApps = yield* cachedApps;
  const discoveryToolApps = sameAppIds
    ? discoveryApps
    : yield* sharedApps("discoveryToolApps", toolAppIds).cached;
  type RequirementsRead = Effect.Effect<ReadonlyMap<VersionId, RequiredAccounts>, StorageError>;
  const requirementsByVersion = new Map<VersionId, RequirementsRead>();
  const requirementsOf = (app: ListedApp, listed: ReadonlyArray<ListedApp>) =>
    Effect.gen(function* () {
      const version = app.activeVersion;
      if (version === null) return { accounts: {} };
      if (!requirementsByVersion.has(version)) {
        const asked = new Set<VersionId>();
        const read: RequirementsRead = yield* Effect.cached(
          Effect.suspend(() => requiredAccounts([...asked])).pipe(Effect.provideContext(context)),
        );
        for (const { activeVersion } of listed)
          if (activeVersion !== null && !requirementsByVersion.has(activeVersion)) {
            asked.add(activeVersion);
            requirementsByVersion.set(activeVersion, read);
          }
      }
      const requirements = (yield* requirementsByVersion.get(version) ?? new StorageError()).get(
        version,
      );
      return requirements ?? (yield* new StorageError());
    });
  const activeRequirements = (input: Parameters<McpBackend<Error>["listAccounts"]>[0]) =>
    Effect.gen(function* () {
      const apps = yield* discoveryApps;
      const app = apps.find((app) => app.id === input.app);
      return app === undefined ||
        (input.version !== undefined && input.version !== app.activeVersion)
        ? undefined
        : yield* requirementsOf(app, apps);
    });
  const accountsOf = (apps: typeof readApps) =>
    Effect.flatMap(apps, (apps) => callerLinkedAccounts(apps.map((app) => app.id))).pipe(
      Effect.provideContext(context),
    );
  const discoveryAccounts = yield* Effect.cached(
    share("discoveryAccounts", accountsOf(discoveryApps), accountsOf(readApps)),
  );
  const accessOf = (apps: typeof readApps) =>
    Effect.gen(function* () {
      const permitted = (yield* apps).filter((app) => permitsApp(policy, app.id));
      const ids = permitted.map((app) => app.id);
      if (!Arr.isReadonlyArrayNonEmpty(ids)) return undefined;
      const read = yield* resourceAuthorityForAppsWithLinks(organization.organization, user, ids);
      return { ...read, apps: permitted };
    }).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
      Effect.provideContext(context),
    );
  const discoveryAccess = yield* Effect.cached(
    share("discoveryAccess", accessOf(discoveryApps), accessOf(readApps)),
  );
  const accessFromDiscovery = (app: AppId) =>
    Effect.map(discoveryAccess, (read) =>
      read === undefined || !read.apps.some((listed) => listed.id === app)
        ? undefined
        : { access: read.access.find((policy) => policy.app === app), links: read.links.user },
    );
  const selectionsFor = (batch: ReadonlySet<AppId>, access = discoveryAccess) =>
    Effect.gen(function* () {
      const read = yield* access;
      if (read === undefined) return undefined;
      const selections = new Map(
        yield* Effect.forEach(
          read.apps.filter((app) => batch.has(app.id)),
          (app) =>
            Effect.map(
              Effect.exit(
                Effect.flatMap(requirementsOf(app, read.apps), (requirements) =>
                  selectedAppFrom(
                    { ...app, requirements },
                    read.access.find((policy) => policy.app === app.id),
                    read.links,
                  ),
                ),
              ),
              (selected) => [app.id, selected] as const,
            ),
        ),
      );
      const targets = [...selections.values()].flatMap((selected) =>
        Exit.isSuccess(selected) && selected.value.app.activeVersion !== null
          ? [
              {
                app: selected.value.app.id,
                version: selected.value.app.activeVersion,
                accounts: selected.value.accounts,
              },
            ]
          : [],
      );
      return { selections, targets };
    }).pipe(Effect.provideContext(context));
  const searchReadsFor = (batch: ReadonlySet<AppId>) =>
    Effect.gen(function* () {
      const selected = yield* selectionsFor(batch);
      if (selected === undefined) return undefined;
      const { selections, targets } = selected;
      const prefetched = yield* (yield* sdk)[PrefetchHost].searchable({
        owner: organization.owner,
        targets,
      });
      return { selections, prefetched };
    }).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
      Effect.provideContext(context),
    );
  type SearchReads = Effect.Success<ReturnType<typeof searchReadsFor>>;
  const searchBatches = new Map<AppId, Effect.Effect<SearchReads>>();
  const searchReads = (app: AppId, batch: ReadonlyArray<AppId> | undefined) =>
    Effect.gen(function* () {
      if (batch === undefined || !batch.includes(app)) return undefined;
      const claimed = searchBatches.get(app);
      if (claimed !== undefined) return yield* claimed;
      const members = new Set<AppId>();
      const reads = yield* Effect.cached(Effect.suspend(() => searchReadsFor(members)));
      for (const member of batch)
        if (!searchBatches.has(member)) {
          members.add(member);
          searchBatches.set(member, reads);
        }
      return yield* searchBatches.get(app) ?? reads;
    });
  const targetsFor = (apps: ReadonlySet<AppId>, access?: typeof discoveryAccess) =>
    Effect.flatMap(selectionsFor(apps, access), (chosen) =>
      chosen === undefined ? Effect.fail(new StorageError()) : Effect.succeed(chosen.targets),
    );
  const targetsNow = (apps: ReadonlySet<AppId>) =>
    targetsFor(
      apps,
      accessOf(Effect.map(discoveryApps, (listed) => listed.filter((app) => apps.has(app.id)))),
    );
  const listedSkills = skillListings({
    targetsAsListed: (apps) => Effect.catch(targetsFor(apps), () => targetsNow(apps)),
    targetsNow,
    prefetch: (input) =>
      Effect.flatMap(sdk, (executor) =>
        executor[PrefetchHost].skills({ ...input, owner: organization.owner }),
      ),
  });
  const explained = (error: AccountRequired) =>
    Effect.gen(function* () {
      if (error.scope !== "user" || user === undefined) return error;
      const { requirements } = yield* (yield* sdk).apps.version({
        owner: organization.owner,
        app: error.app,
        version: error.version,
      });
      const linked = linkedRequirements(
        requirements.accounts,
        "user",
        (yield* linkedAccounts(yield* policyDatabase, { subject: user, apps: [error.app] })).map(
          (link) => ({ requirement: link.requirement, account: link }),
        ),
      );
      const requirement = linked[error.slot];
      const refusal =
        requirement === undefined
          ? undefined
          : untargetedLinkRefusal(policy, error.app, { [error.slot]: requirement });
      return refusal === undefined ? error : new GrantForbidden({ refusal });
    }).pipe(Effect.provideContext(context));
  const grantRefusal = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    work.pipe(
      Effect.catchIf(
        (error: E) => Schema.is(AccountRequired)(error),
        (error) => Effect.flatMap(explained(error), Effect.fail),
      ),
    );
  const subscriber = Effect.gen(function* () {
    if (grant === undefined || user === undefined) return yield* new OrganizationForbidden();
    return { principal: grant, subject: user };
  });
  const requireUsableApp = (app: AppId) =>
    Effect.gen(function* () {
      yield* authorizeApp(app);
      if (!(yield* discoveryApps).some((candidate) => candidate.id === app))
        return yield* new AppNotFound({ app });
      yield* requireAppAccess(app, "use");
    });
  const admitted = (
    app: AppId,
    read: Effect.Success<typeof SelectionReadAhead>,
    fold: Effect.Success<typeof FoldReadAhead>,
  ) =>
    Effect.gen(function* () {
      if (refusedElicitations.has(app)) return yield* new AppNotFound({ app });
      if (
        read === undefined ||
        read.app !== app ||
        read.owner !== organization.owner ||
        !Result.isSuccess(read.current) ||
        fold === undefined ||
        fold.app !== app ||
        fold.user !== user ||
        fold.organization !== organization.organization ||
        !Exit.isSuccess(fold.result)
      )
        return yield* requireUsableApp(app);
      if (policyPins(policy, "", app) === undefined) yield* authorizeApp(app);
      if (!fold.result.value.access.canUse) return yield* new AppNotFound({ app });
    });
  const keepAccounts = (app: AppId, accounts: AppAccounts, same = sameAccounts) =>
    Effect.gen(function* () {
      const used = yield* CurrentUsedAccounts;
      const first = used?.get(app) ?? { accounts, pinned: false };
      const pinned = first.pinned || policyPins(policy, "", app) !== undefined;
      used?.set(app, { accounts: first.accounts, pinned });
      if (pinned && !same(first.accounts, accounts)) return yield* new AppAccountsChanged({ app });
    });
  const startCall = (
    input: Parameters<McpBackend<Error>["callTool"]>[0],
    options?: ToolInvocationOptions,
  ) =>
    Effect.gen(function* () {
      const owner = yield* currentOwner;
      const executor = yield* sdk;
      const read = yield* SelectionReadAhead;
      const { version, accounts, kind } = yield* checkedToolCall(
        executor,
        owner,
        input,
        (selected, described) => authorizeTool({ ...input, ...selected }, described),
        read,
      );
      yield* keepAccounts(input.app, accounts);
      yield* recordCallDetails({ version, accounts, ...(kind === undefined ? {} : { kind }) });
      const call = executor.tools.call({ ...input, version, accounts, kind }, options);
      return yield* (yield* ConcurrentStatements) !== undefined
        ? call.pipe(Effect.provideService(InvocationSelection, { app: input.app, owner, accounts }))
        : call;
    });
  const recordedCall = <E, R>(
    input: Parameters<McpBackend<Error>["callTool"]>[0],
    work: Effect.Effect<ToolCallResult, E, R>,
  ) =>
    Effect.gen(function* () {
      const execution = yield* CurrentMcpExecution;
      const logged = yield* loggedToolCall(yield* caller(execution), input, true, work);
      if (logged.reference !== undefined) (yield* ToolCallRecorded)?.(logged.reference);
      return yield* logged.exit;
    }).pipe((work) => observe("callTool", work));
  const backend = {
    findEventSubscription: (key) =>
      Effect.gen(function* () {
        const { principal } = yield* subscriber;
        const found = yield* (yield* sdk).events.find({ ...key, principal });
        return found !== null && found.owner === organization.owner ? found : null;
      }).pipe((work) => observe("findEventSubscription", work, "read")),
    subscribeEvent: ({ key, ...input }) =>
      Effect.gen(function* () {
        const { principal, subject } = yield* subscriber;
        const { target } = input;
        if (target.app !== null)
          yield* requireUsableApp(target.app).pipe(
            Effect.catchTag("AppNotFound", () => Effect.fail(new EventNotFound({ kind: "event" }))),
          );
        return yield* (yield* sdk).events.subscribe({
          ...input,
          target:
            target.app === null
              ? { owner: organization.owner, app: null, event: null }
              : { app: target.app, event: target.event },
          key: { ...key, principal },
          subject,
        });
      }).pipe((work) => observe("subscribeEvent", work)),
    unsubscribeEvent: ({ key }) =>
      Effect.gen(function* () {
        const { principal } = yield* subscriber;
        yield* (yield* sdk).events.unsubscribe({ ...key, principal });
      }).pipe((work) => observe("unsubscribeEvent", work)),
    eventDefinitions: () =>
      Effect.gen(function* () {
        return yield* declaredEventTypes(yield* sdk, yield* discoveryApps);
      }).pipe((work) => observe("eventDefinitions", work, "read")),
    listSkills: (input, options) =>
      observe("listSkills", grantRefusal(listAppSkills(input, options)), "read"),
    bundleSkills: (input, options) =>
      observe("bundleSkills", grantRefusal(listedSkills.bundle(input, options)), "read"),
    readSkill: (input) => observe("readSkill", grantRefusal(readAppSkill(input)), "read"),
    openSkill: (input, choose) =>
      observe("openSkill", grantRefusal(openAppSkill(input, choose)), "read"),
    authorizeElicitation: (input) =>
      Effect.gen(function* () {
        const owner = yield* currentOwner;
        const executor = yield* sdk;
        const { app, linked } = yield* usableAppWithLinks(executor, owner, input.app).pipe(
          Effect.tapErrorTag(["OrganizationForbidden", "AppNotFound"], () =>
            Effect.sync(() => refusedElicitations.add(input.app)),
          ),
        );
        const { version, accounts } = yield* pinnedActiveVersion(
          { app, accounts: yield* callerAccounts(app, linked) },
          undefined,
        );
        yield* authorizeTool({ ...input, version, accounts }).pipe(
          Effect.mapError(() => new ElicitationFailed({ reason: "forbidden" })),
        );
      }).pipe(
        (work) => observe("authorizeElicitation", work),
        Effect.catchTags({
          OrganizationForbidden: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
          AppNotFound: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
          AccountRequired: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
          AppNotDeployed: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
          VersionNotFound: () => Effect.fail(new ElicitationFailed({ reason: "forbidden" })),
          StorageError: () => Effect.fail(new ElicitationFailed({ reason: "transport" })),
        }),
      ),
    listApps: (input = {}) =>
      (input.toolsOnly ? discoveryToolApps : discoveryApps).pipe(
        Effect.map((apps) => {
          if (input.ids === undefined) return apps;
          const requested = new Set(input.ids);
          return apps.filter((app) => requested.has(app.id));
        }),
        (work) => observe("listApps", work, "read"),
      ),
    listAccounts: (input) =>
      Effect.gen(function* () {
        yield* authorizeApp(input.app);
        yield* Effect.forkChild(Effect.ignore(activeRequirements(input)));
        const discovered =
          input.accessCheckedNext === true ? undefined : yield* accessFromDiscovery(input.app);
        if (discovered !== undefined) {
          if (discovered.access === undefined || !discovered.access.canUse)
            return yield* new OrganizationForbidden();
        } else if (input.accessCheckedNext !== true) yield* requireAppAccess(input.app, "use");
        const apps = yield* discoveryApps;
        const app = apps.find((app) => app.id === input.app);
        if (app === undefined) return yield* new AppNotFound({ app: input.app });
        const requirements =
          input.version === undefined || input.version === app.activeVersion
            ? yield* requirementsOf(app, apps)
            : (yield* (yield* sdk).apps.version({
                owner: organization.owner,
                app: app.id,
                version: input.version,
              })).requirements;
        const linked = yield* discovered === undefined
          ? discoveryAccounts
          : permittedLinks(discovered.links);
        return linkedRequirements(
          requirements.accounts,
          "user",
          linked
            .filter((account) => account.app === app.id)
            .map((link) => ({ requirement: link.requirement, account: link })),
        );
      }).pipe((work) => observe("listAccounts", work, "read")),
    listTools: (input, options) =>
      observe("listTools", grantRefusal(listTools(input, options)), "read"),
    searchableTools: (input, options) =>
      Effect.gen(function* () {
        const reads = yield* searchReads(input.app, options?.searchBatch);
        const selected = reads?.selections.get(input.app);
        return yield* reads === undefined || selected === undefined
          ? searchableTools(input, options)
          : searchableTools(input, options, selected).pipe(
              Effect.provideService(SearchablePrefetch, reads.prefetched),
            );
      }).pipe((work) => observe("searchableTools", grantRefusal(work), "read")),
    searchTools: (input) => observe("searchTools", searchTools(input), "read"),
    callTool: (input, options?: ToolInvocationOptions) =>
      recordedCall(input, grantRefusal(startCall(input, options))),
    resolvesCallAccounts: () => Effect.succeed(true),
    resumeInvocation: (request, response, options?: ToolInvocationOptions) =>
      loggedToolResume(
        request.requestId,
        Effect.gen(function* () {
          yield* authorizeSavedTool(request.invocation);
          const owner = yield* currentOwner;
          yield* requireAppAccess(request.invocation.app, "use");
          const executor = yield* sdk;
          yield* checkInvocationAccounts(executor, owner, request.invocation);
          const usage = yield* CurrentUsage;
          return yield* executor.tools
            .resume({ requestId: request.requestId, owner, response }, options)
            .pipe(
              Effect.provideService(CurrentUsage, {
                ...usage,
                app_id: request.invocation.app,
                tool_name: request.invocation.tool,
              }),
            );
        }),
      ).pipe(
        Effect.flatMap(({ exit }) => exit),
        (work) => observe("resumeInvocation", work),
      ),
  } satisfies McpBackend<Error>;
  const extension = yield* McpBackendExtension;
  if (extension === undefined) return backend;
  return extension(backend, {
    executor: sdk,
    owner: organization.owner,
    pins: (app, forEvent) => Effect.succeed(policyPins(policy, grant ?? "", app, forEvent)),
    caller: Effect.gen(function* () {
      if (user === undefined) return yield* new OrganizationForbidden();
      return {
        user: {
          id: user,
          ...(profile === undefined ? {} : { name: profile.name, email: profile.email }),
        },
        organization: { id: organization.organization },
        role: organization.role,
      };
    }),
    admit: (app) =>
      Effect.gen(function* () {
        const listed = yield* CurrentListedConnection;
        if (listed !== undefined && !(yield* listed.unchangedNow))
          return yield* new ReadSkillsAlone();
        const read = yield* SelectionReadAhead;
        const fold = yield* FoldReadAhead;
        return yield* admitted(app, read, fold).pipe(Effect.provideContext(context));
      }),
    unversioned: (app) =>
      Effect.map(SelectionReadAhead, (read) =>
        read !== undefined &&
        read.app === app &&
        read.owner === organization.owner &&
        Result.isSuccess(read.current)
          ? read.current.success.activeVersion === null
          : undefined,
      ),
    authorizeCall: (app, tool) => {
      const pinned = (ids: ReadonlyArray<string>): AppAccounts => ({
        app: {},
        user: { pinned: ids.map((id) => AccountId.make(id)) },
      });
      const pins = policyPins(policy, "", app);
      const accounts = pins === undefined ? { app: {} } : pinned(pins.accounts);
      return authorizeTool({ app, tool: tool.name, accounts }, tool).pipe(
        Effect.andThen(
          keepAccounts(
            app,
            accounts,
            (first, now) =>
              sameAccounts(pinned(userAccountIds(first)), now) &&
              userAccountIds(first).join() === userAccountIds(now).join(),
          ),
        ),
        Effect.provideContext(context),
      );
    },
    recordCall: (input, work) => recordedCall(input, work),
    recordResume: (requestId, work) =>
      loggedToolResume(requestId, work).pipe(
        Effect.flatMap(({ exit }) => exit),
        (logged) => observe("resumeInvocation", logged),
      ),
  });
});
