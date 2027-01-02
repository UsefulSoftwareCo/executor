import type { McpBackend, NativeApp, ToolsWithheld } from "@executor-js/mcp";
import {
  ElicitationFailed,
  invocationAccounts,
  type AccountId,
  type AppAccounts,
  type AppId,
  type Cursor,
  type VersionId,
  type ToolKind,
  type ToolName,
  type ToolListOptions,
  type ToolPage,
} from "@executor-js/sdk/core";
import { type PagingStalled, pageProgress } from "@executor-js/utils/paging";
import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import {
  appEntryPolicies,
  permitsApp,
  permitsEvent,
  permitsAccounts,
  permittedTargets,
  permitsRouter,
  discoverableTools,
  permitsTool,
  runPermission,
  discoversTool,
  permittedAppIds,
  permittedToolAppIds,
  requiresToolMetadata,
  type AuthorizationPolicy,
} from "@executor-js/authorization";
import type { Grant } from "../contracts/grant.ts";
import {
  GrantForbidden,
  grantAuthorization,
  targetedLinks,
  type GrantRefusal,
} from "../contracts/grant-enforcement.ts";

interface Invocation {
  readonly app: AppId;
  readonly tool: ToolName;
  readonly accounts?: AppAccounts | undefined;
  readonly version?: VersionId | undefined;
  readonly kind?: ToolKind | undefined;
}
type ToolListInput = Parameters<McpBackend<never>["listTools"]>[0];
const named = (accounts: AppAccounts | undefined) =>
  accounts === undefined ? [] : [...new Set(Object.values(accounts.user ?? {}).flat())];

export const restrictMcpBackend = <E extends Error, G extends Error>(
  backend: McpBackend<E>,
  current: Effect.Effect<Grant, G>,
): McpBackend<E | G | GrantForbidden | PagingStalled> => {
  const authority = current.pipe(Effect.map((grant) => grantAuthorization(grant.policy)));
  const refuse = (refusal: GrantRefusal | undefined) =>
    refusal === undefined ? Effect.void : Effect.fail(new GrantForbidden({ refusal }));
  const appRefusal = (policy: AuthorizationPolicy, app: AppId): GrantRefusal | undefined =>
    permitsApp(policy, app) ? undefined : { reason: "app", app };
  const targetRefusal = (app: AppId, ids: readonly AccountId[]): GrantRefusal => {
    const [first, ...rest] = ids;
    return first === undefined
      ? { reason: "target", app }
      : { reason: "target", app, accounts: [first, ...rest] };
  };
  const accountsRefusal = (
    policy: AuthorizationPolicy,
    app: AppId,
    ids: readonly AccountId[],
  ): GrantRefusal | undefined =>
    appRefusal(policy, app) ??
    (permitsAccounts(policy, app, ids) ? undefined : targetRefusal(app, ids));
  const appCheck = (policy: AuthorizationPolicy, app: AppId, accounts: AppAccounts | undefined) => {
    const ids = named(accounts);
    return refuse(ids.length === 0 ? appRefusal(policy, app) : accountsRefusal(policy, app, ids));
  };
  const checkApp = (app: AppId, accounts: AppAccounts | undefined) =>
    authority.pipe(Effect.flatMap((policy) => appCheck(policy, app, accounts)));
  const permittedPage = (
    policy: AuthorizationPolicy,
    app: AppId,
    page: ToolPage,
  ): ToolPage & ToolsWithheld => {
    const items = page.items.filter((tool) => discoversTool(policy, { app, tool }));
    return {
      ...page,
      items,
      routers: page.routers.filter((router) =>
        permitsRouter(policy, { app, path: router.path }, page.items),
      ),
      ...(items.length < page.items.length ? { withheld: true as const } : {}),
    };
  };
  const fullListing = (input: ToolListInput, options: ToolListOptions | undefined) =>
    Effect.gen(function* () {
      let page = yield* backend.listTools(input, options);
      const version = page.version;
      const items = [...page.items];
      const progress = pageProgress("the app's tools");
      while (page.next !== undefined) {
        yield* progress(page.next);
        page = yield* backend.listTools({ ...input, version, cursor: page.next }, options);
        items.push(...page.items);
      }
      return { ...page, items, next: undefined };
    });
  const entryCatalogs = (
    policy: AuthorizationPolicy,
    input: ToolListInput & { readonly accounts: AppAccounts },
    options: ToolListOptions | undefined,
  ) =>
    Effect.gen(function* () {
      const linked = yield* backend.listAccounts({ app: input.app });
      const parts: Array<{ readonly entry: AuthorizationPolicy; readonly accounts: AppAccounts }> =
        [];
      for (const entry of appEntryPolicies(policy, input.app) ?? []) {
        const targets = permittedTargets(entry.tools, input.app);
        const user: Record<string, ReadonlyArray<AccountId>> = {};
        let usable = true;
        for (const [slot, ids] of Object.entries(input.accounts.user ?? {})) {
          const kept = targets === undefined ? ids : ids.filter((id) => targets.accounts.has(id));
          const many = Object.hasOwn(linked, slot) && linked[slot]?.cardinality === "many";
          if (kept.length === 0 && ids.length > 0 && !many) usable = false;
          user[slot] = kept;
        }
        const accounts: AppAccounts =
          input.accounts.user === undefined
            ? { app: input.accounts.app }
            : { app: input.accounts.app, user };
        if (usable && permitsAccounts(entry, input.app, named(accounts)))
          parts.push({ entry, accounts });
      }
      const [first, ...rest] = parts;
      if (first === undefined)
        return yield* new GrantForbidden({
          refusal: targetRefusal(input.app, named(input.accounts)),
        });
      const listed = yield* fullListing({ ...input, accounts: first.accounts }, options);
      const items = new Map<string, ToolPage["items"][number]>();
      const routers = new Map<string, ToolPage["routers"][number]>();
      const merge = (entry: AuthorizationPolicy, page: ToolPage) => {
        const permitted = permittedPage(entry, input.app, page);
        for (const tool of permitted.items) if (!items.has(tool.name)) items.set(tool.name, tool);
        for (const router of permitted.routers)
          if (!routers.has(router.path)) routers.set(router.path, router);
      };
      merge(first.entry, listed);
      for (const part of rest)
        merge(
          part.entry,
          yield* fullListing(
            { ...input, accounts: part.accounts, version: listed.version },
            options,
          ),
        );
      return {
        version: listed.version,
        accounts: input.accounts,
        items: [...items.values()],
        routers: [...routers.values()],
      } satisfies ToolPage;
    });
  const describe = (input: Invocation) =>
    Effect.gen(function* () {
      let cursor: Cursor | undefined;
      let version = input.version;
      const progress = pageProgress("the app's tools");
      do {
        const page = yield* backend.listTools(
          { app: input.app, accounts: input.accounts, version, cursor },
          { unboundedPages: true },
        );
        version = page.version;
        const tool = page.items.find((item) => item.name === input.tool);
        if (tool !== undefined) return { tool, version };
        cursor = page.next;
        yield* progress(cursor);
      } while (cursor !== undefined);
      return undefined;
    });
  const hostPicked = (policy: AuthorizationPolicy, input: Invocation) =>
    Effect.gen(function* () {
      const accounts = named(input.accounts);
      if (accounts.length > 0 || backend.hostPicksAccounts === undefined) return accounts;
      const targets = permittedTargets(policy.tools, input.app);
      if (targets === undefined || targets.accounts.size === 0) return accounts;
      return (yield* backend.hostPicksAccounts(input.app)) ? [...targets.accounts] : accounts;
    });
  const authorize = (policy: AuthorizationPolicy, input: Invocation) =>
    Effect.gen(function* () {
      const request = {
        app: input.app,
        tool: { name: input.tool },
        accounts: yield* hostPicked(policy, input),
      };
      const toolRefusal = (allowed: boolean): GrantRefusal | undefined =>
        allowed
          ? undefined
          : (accountsRefusal(policy, input.app, request.accounts) ?? {
              reason: "tool",
              app: input.app,
              tool: input.tool,
            });
      if (!requiresToolMetadata(policy.tools, input.app)) {
        yield* refuse(toolRefusal(permitsTool(policy, request)));
        return { version: input.version, kind: input.kind };
      }
      const described = yield* describe(input);
      const permission =
        described === undefined
          ? undefined
          : runPermission(policy, { ...request, tool: described.tool });
      yield* refuse(
        toolRefusal(permission === "any" || (permission === "query" && input.kind !== "mutation")),
      );
      return {
        version: described?.version,
        kind: permission === "query" ? ("query" as const) : input.kind,
      };
    });
  const check = (input: Invocation) =>
    Effect.flatMap(authority, (policy) => authorize(policy, input));
  const checkEvent = (app: AppId, event: string) =>
    authority.pipe(
      Effect.flatMap((policy) =>
        refuse(
          !permitsApp(policy, app)
            ? { reason: "app", app }
            : !permitsEvent(policy, app, event)
              ? { reason: "events", app }
              : undefined,
        ),
      ),
    );
  const checkSelectedApp = (app: AppId) =>
    authority.pipe(
      Effect.flatMap((policy) =>
        refuse(permitsApp(policy, app) ? undefined : { reason: "app", app }),
      ),
    );
  const acceptsUnlistedTools = backend.acceptsUnlistedTools;
  const hostPicksAccounts = backend.hostPicksAccounts;
  const resolvesCallAccounts = backend.resolvesCallAccounts;
  const hintAppBySlug = backend.hintAppBySlug;
  const describeTool = backend.describeTool;
  const eventDefinitions = backend.eventDefinitions;
  const resumeLostQuestion = backend.resumeLostQuestion;
  const native = backend.nativeApps;
  const permittedNative = (policy: AuthorizationPolicy, apps: ReadonlyArray<NativeApp>) =>
    apps.flatMap((app) => {
      const id = app.app as AppId;
      if (!permitsApp(policy, id)) return [];
      const tools = app.tools.filter((tool) =>
        discoversTool(policy, {
          app: id,
          tool: { name: tool.name as ToolName, readOnly: tool.readOnly },
        }),
      );
      return tools.length === 0 ? [] : [{ ...app, tools }];
    });
  const declaredPerRequest = new WeakMap<object, ReadonlyArray<NativeApp>>();
  const declaredOncePerRequest: Effect.Effect<ReadonlyArray<NativeApp>, E> = Effect.gen(
    function* () {
      if (native === undefined) return [];
      const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
      const kept = Option.isSome(request) ? declaredPerRequest.get(request.value) : undefined;
      if (kept !== undefined) return kept;
      const apps = yield* native.declared;
      if (Option.isSome(request)) declaredPerRequest.set(request.value, apps);
      return apps;
    },
  );
  const permittedListing = <L extends { readonly app: string }, F>(
    listing: Effect.Effect<ReadonlyArray<L>, F>,
  ) =>
    Effect.gen(function* () {
      const policy = yield* authority;
      if (permittedAppIds(policy)?.length === 0) return [];
      return (yield* listing).filter((app) => permitsApp(policy, app.app as AppId));
    });
  const whenSlugPermitted = <A, F>(slug: string, work: Effect.Effect<A | undefined, F>) =>
    Effect.gen(function* () {
      if (native === undefined) return undefined;
      const policy = yield* authority;
      const app = (yield* native.served).find((served) => served.slug === slug);
      return app !== undefined && permitsApp(policy, app.app as AppId) ? yield* work : undefined;
    });
  return {
    ...(native === undefined
      ? {}
      : {
          nativeApps: {
            declared: declaredOncePerRequest,
            visible: Effect.gen(function* () {
              const policy = yield* authority;
              const permitted = new Set(
                permittedNative(policy, yield* declaredOncePerRequest).flatMap((app) =>
                  app.tools.map((tool) => `${app.slug}.${tool.name}`),
                ),
              );
              if (permitted.size === 0) return new Set<string>();
              const visible = yield* native.visible;
              return new Set([...visible].filter((name) => permitted.has(name)));
            }),
            readPage: (input: { readonly slug: string; readonly uri: string }) =>
              Effect.gen(function* () {
                const policy = yield* authority;
                const permitted = permittedNative(policy, yield* declaredOncePerRequest).some(
                  (app) =>
                    app.slug === input.slug &&
                    app.tools.some((tool) => tool.ui.resourceUri === input.uri),
                );
                return permitted
                  ? yield* native.readPage(input)
                  : ({ missing: "not-found" } as const);
              }),
            served: Effect.gen(function* () {
              const policy = yield* authority;
              return (yield* native.served).filter((app) => permitsApp(policy, app.app as AppId));
            }),
            resources: permittedListing(native.resources),
            resourceTemplates: permittedListing(native.resourceTemplates),
            prompts: permittedListing(native.prompts),
            readResource: (input: Parameters<typeof native.readResource>[0]) =>
              whenSlugPermitted(input.slug, native.readResource(input)),
            getPrompt: (input: Parameters<typeof native.getPrompt>[0]) =>
              whenSlugPermitted(input.slug, native.getPrompt(input)),
            complete: (input: Parameters<typeof native.complete>[0]) =>
              whenSlugPermitted(input.slug, native.complete(input)),
          },
        }),
    ...(acceptsUnlistedTools === undefined
      ? {}
      : {
          acceptsUnlistedTools: (app: AppId) =>
            authority.pipe(
              Effect.flatMap((policy) =>
                permitsApp(policy, app) ? acceptsUnlistedTools(app) : Effect.succeed(false),
              ),
              Effect.orElseSucceed(() => false),
            ),
        }),
    ...(describeTool === undefined
      ? {}
      : {
          describeTool: (input: Parameters<typeof describeTool>[0]) =>
            Effect.flatMap(checkSelectedApp(input.app), () => describeTool(input)),
        }),
    ...(resumeLostQuestion === undefined ? {} : { resumeLostQuestion }),
    ...(eventDefinitions === undefined ? {} : { eventDefinitions }),
    ...(hostPicksAccounts === undefined ? {} : { hostPicksAccounts }),
    ...(resolvesCallAccounts === undefined
      ? {}
      : {
          resolvesCallAccounts: (app: AppId) =>
            authority.pipe(
              Effect.flatMap((policy) => {
                if (!permitsApp(policy, app) || requiresToolMetadata(policy.tools, app))
                  return Effect.succeed(false);
                const targets = permittedTargets(policy.tools, app);
                if (targets !== undefined && targets.accounts.size > 0)
                  return Effect.succeed(false);
                return resolvesCallAccounts(app);
              }),
              Effect.orElseSucceed(() => false),
            ),
        }),
    ...(hintAppBySlug === undefined
      ? {}
      : {
          hintAppBySlug: (slug: string) =>
            authority.pipe(
              Effect.flatMap((policy) =>
                hintAppBySlug(slug).pipe(
                  Effect.map((app) => {
                    if (app === undefined) return undefined;
                    if (!permitsApp(policy, app.id) || requiresToolMetadata(policy.tools, app.id))
                      return undefined;
                    const targets = permittedTargets(policy.tools, app.id);
                    if (targets !== undefined && targets.accounts.size > 0) return undefined;
                    return app;
                  }),
                ),
              ),
              Effect.orElseSucceed(() => undefined),
            ),
        }),
    findEventSubscription: (key) => backend.findEventSubscription(key),
    subscribeEvent: (input) =>
      (input.target.app === null
        ? authority
        : input.target.event === null
          ? checkSelectedApp(input.target.app)
          : checkEvent(input.target.app, input.target.event)
      ).pipe(Effect.andThen(() => backend.subscribeEvent(input))),
    unsubscribeEvent: (input) =>
      authority.pipe(
        Effect.flatMap((policy) =>
          refuse(
            input.app === null || permitsApp(policy, input.app)
              ? undefined
              : { reason: "app", app: input.app },
          ),
        ),
        Effect.andThen(() => backend.unsubscribeEvent(input)),
      ),
    listSkills: (input, options) =>
      checkApp(input.app, input.accounts).pipe(
        Effect.andThen(() => backend.listSkills(input, options)),
      ),
    bundleSkills: (input, options) =>
      checkApp(input.app, input.accounts).pipe(
        Effect.andThen(() => backend.bundleSkills(input, options)),
      ),
    readSkill: (input) =>
      checkApp(input.app, input.accounts).pipe(Effect.andThen(() => backend.readSkill(input))),
    openSkill: (input, choose) =>
      checkApp(input.app, input.accounts).pipe(
        Effect.andThen(() => backend.openSkill(input, choose)),
      ),
    listApps: (input) =>
      Effect.gen(function* () {
        const grant = yield* authority;
        const ids = input?.toolsOnly
          ? permittedToolAppIds(grant, input?.ids)
          : permittedAppIds(grant, input?.ids);
        return yield* backend.listApps({
          ids,
          ...(input?.toolsOnly === undefined ? {} : { toolsOnly: input.toolsOnly }),
        });
      }),
    listAccounts: (input) =>
      Effect.gen(function* () {
        const policy = yield* authority;
        yield* refuse(appRefusal(policy, input.app));
        return targetedLinks(policy, input.app, yield* backend.listAccounts(input));
      }),
    listTools: (input, options) =>
      Effect.gen(function* () {
        const policy = yield* authority;
        yield* refuse(appRefusal(policy, input.app));
        const ids = named(input.accounts);
        if (
          input.accounts === undefined ||
          ids.length === 0 ||
          permitsAccounts(policy, input.app, ids)
        ) {
          const page = yield* backend.listTools(input, options);
          yield* refuse(accountsRefusal(policy, input.app, named(page.accounts)));
          return permittedPage(policy, input.app, page);
        }
        if (input.cursor !== undefined)
          return yield* new GrantForbidden({ refusal: targetRefusal(input.app, ids) });
        return yield* entryCatalogs(policy, { ...input, accounts: input.accounts }, options);
      }),
    searchableTools: (input, options) =>
      Effect.gen(function* () {
        const policy = yield* authority;
        yield* appCheck(policy, input.app, input.accounts);
        const searchable = yield* backend.searchableTools(input, options);
        yield* refuse(accountsRefusal(policy, input.app, named(searchable.accounts)));
        return {
          ...searchable,
          routers: searchable.routers.filter((router) =>
            permitsRouter(policy, { app: input.app, path: router.path }, []),
          ),
        };
      }),
    searchTools: (input) =>
      Effect.gen(function* () {
        const policy = yield* authority;
        const page = yield* backend.searchTools({
          ...input,
          targets: input.targets.map((target) => {
            const scope =
              appRefusal(policy, target.app) === undefined
                ? input.presence === true
                  ? undefined
                  : discoverableTools(policy, target.app)
                : { readOnly: false, names: [] };
            return scope === undefined ? target : { ...target, scopes: [...target.scopes, scope] };
          }),
        });
        return {
          ...page,
          items: page.items.map(({ router, ...item }) => {
            const target = input.targets[item.target];
            return router !== undefined &&
              target !== undefined &&
              permitsRouter(policy, { app: target.app, path: router.path }, [item.tool])
              ? { ...item, router }
              : item;
          }),
        };
      }),
    callTool: (input, options) =>
      Effect.gen(function* () {
        const { version, kind } = yield* check(input);
        return yield* backend.callTool(
          { ...input, ...(version === undefined ? {} : { version }), kind },
          options,
        );
      }),
    resumeInvocation: (request, response, options) =>
      Effect.gen(function* () {
        const { invocation } = request;
        const { kind } = yield* check({
          app: invocation.app,
          tool: invocation.tool,
          accounts: invocationAccounts(invocation),
          version: invocation.version,
          kind: invocation.kind,
        });
        if (kind !== invocation.kind)
          yield* refuse({ reason: "tool", app: invocation.app, tool: invocation.tool });
        return yield* backend.resumeInvocation(request, response, options);
      }),
    authorizeElicitation: (input) =>
      check(input).pipe(
        Effect.mapError(() => new ElicitationFailed({ reason: "forbidden" })),
        Effect.andThen(() => backend.authorizeElicitation(input)),
      ),
  };
};
