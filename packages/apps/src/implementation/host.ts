import { folderSkillsEffect } from "./skill-files.ts";
import { AppSkillMetadata, AppSkills, AppSkillSource, SkillFile } from "../contracts/skills.ts";
import { accountProviderError, httpProviderError, parseProviderError } from "./provider-error.ts";
import { ResponseStatusError } from "../contracts/http.ts";
import { OpenapiResponseError } from "../contracts/api-response-error.ts";
import { toPromise } from "./authoring.ts";
import type { WorkflowControls, WorkflowReads } from "../contracts/workflows.ts";
import {
  WorkflowFailure,
  WorkflowValue,
  HostedWorkflow,
  WorkflowReplay,
} from "../contracts/workflows.ts";
import { ResolveAccountHint } from "./account-router.ts";
import { makeWorkflowContext, workflowSafe } from "./workflow-context.ts";
/** Framework-owned dispatch. Each inspect/call binds accounts and evaluates afresh. */
import { Cause, Clock, Effect, Match, Option, Redacted, Schema } from "effect";
import { captureTelemetry, owned, type InvocationTelemetry } from "@executor-js/telemetry";
import { appInvocationFetch } from "./network.ts";
import { dedent, dedentFieldHelp } from "./help-text.ts";
import { withoutHelp } from "../contracts/help-text.ts";
import type { AccountSlots, BoundAccounts, ScopedSlots } from "../contracts/app.ts";
import type { AppIcons } from "../contracts/icons.ts";
import {
  DeclaredProvider,
  DeclaredRequirements,
  type DeclaredAccountSlots,
  InvocationDeadline,
  CallerSession as CallerSessionName,
  ToolResultObservation,
  AfterReply,
  HostAccountsInvalid,
  HostDeclarationInvalid,
  HostOperationNotFound,
  HostKindMismatch,
  HostOperationFailed,
  HostEvaluationFailed,
  HostInputInvalid,
  HostOutputInvalid,
  HostRequest,
  HostRequestInvalid,
  HostToolNotFound,
  HostToolBlocked,
  HostToolApprovalRequired,
  HostToolPolicyFailed,
  HostedRouter,
  HostedSharedCatalog,
  HostedTool,
  HostedToolSummary,
  ResolvedAccounts,
  scopedSlots,
  type ResolvedAccountSlots,
  HostError,
  TrustedToolApproval,
  type AppHandler,
  type HostContext,
  type SkillIndexEntry,
} from "../contracts/host.ts";
import {
  AccountCheckResult,
  ManyAccounts,
  type AuthMethods,
  type FieldExposure,
  type Provider,
} from "../contracts/provider.ts";
import { JsonValue } from "../contracts/schema.ts";
import { normalizePlacements, type Placement } from "../contracts/placement.ts";
import { withPlacements } from "./placement.ts";
import {
  approvalElicitation,
  ElicitationFailed,
  type ElicitationHandler,
} from "../contracts/elicitation.ts";
import { makeElicit } from "./elicitation.ts";
import { timedInvocation, workflowControlSpan } from "./invocation-timing.ts";
import { inputInvalid } from "./input-problems.ts";
import { decodeToolOutput } from "./tool-output.ts";
import { ApprovalDecision } from "../contracts/approval.ts";
import { jsonSchemaDocument } from "./schema.ts";
import { locate } from "./router.ts";
import { readCatalog, routerSkills } from "./router-catalog.ts";
import { shareCatalog } from "../contracts/shared-catalog.ts";
import { dispatchWebhook } from "./webhooks.ts";
import { declaredEvents, makeEmitter } from "./events.ts";
import type { AppEvent, EmittedEvent } from "../contracts/events.ts";
import { authorSql, hasMigrations, migrate, noDatabase, type StepReplay } from "./sql.ts";
import { isApp, toEffectApp } from "./app.ts";
import { authorCache, unavailableCache } from "./cache.ts";
import {
  deferredFiles,
  readDeferring,
  skillFilesDigest,
  skillsRead,
  type SkillDeferral,
} from "./deferred-skill-files.ts";
import { AccountGenerations, CallerSession } from "./mcp-session.ts";
import type { HostCache } from "../contracts/cache.ts";
import {
  accountSecrets,
  boundFailureMessage,
  describeFailure,
  failureDetail,
  leavingProviderError,
  parseMcpError,
  parseSkillLoadFailed,
} from "./failure-detail.ts";

/** Either catalog detail on the wire; summaries are descriptions without schemas. */
const WireCatalog = Schema.Struct({
  tools: Schema.Array(Schema.Union([HostedTool, HostedToolSummary])),
  routers: Schema.Array(HostedRouter),
});

function safe<A, E>(work: () => Effect.Effect<A, unknown>, failure: E): Effect.Effect<A, E> {
  return Effect.suspend(work).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.fail(failure),
    ),
  );
}

const evaluationSafe = <A>(work: Effect.Effect<A, unknown>, secrets: readonly string[]) =>
  work.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterrupts(cause)) return Effect.interrupt;
      const error = Cause.squash(cause);
      const provider = parseProviderError(error);
      const skills = parseSkillLoadFailed(error);
      const mcp = parseMcpError(error, secrets);
      return Effect.fail(
        Option.isSome(provider)
          ? leavingProviderError(provider.value, secrets, "discover")
          : Option.isSome(skills)
            ? skills.value
            : Option.isSome(mcp)
              ? mcp.value
              : new HostEvaluationFailed(failureDetail(error, secrets)),
      );
    }),
  );

/** Name what the app declared wrongly; declarations bind no accounts. */
const declarationInvalid = (summary: string, cause?: unknown, secrets: readonly string[] = []) =>
  new HostDeclarationInvalid({
    source: "app",
    errorName: "HostDeclarationInvalid",
    message: boundFailureMessage(
      cause === undefined ? summary : `${summary}: ${describeFailure(cause)}`,
      secrets,
    ),
  });

/** Like `safe`, keeping the underlying failure in a declaration error. */
const declarationSafe = <A>(work: () => Effect.Effect<A, unknown>, summary: string) =>
  Effect.suspend(work).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.fail(declarationInvalid(summary, Cause.squash(cause))),
    ),
  );

/** Marked field names, sorted; unmarked providers declare nothing, keeping their identity. */
function declaredExposure(exposure: Readonly<Record<string, FieldExposure>> | undefined) {
  const named = (kind: FieldExposure) =>
    Object.entries(exposure ?? {})
      .filter(([, value]) => value === kind)
      .map(([field]) => field)
      .sort();
  const plain = named("plain");
  const raw = named("raw");
  return { ...(plain.length === 0 ? {} : { plain }), ...(raw.length === 0 ? {} : { raw }) };
}

/** Placements in a stable order; a method without them declares nothing, keeping its identity. */
function declaredPlacements(request: readonly Placement[] | undefined) {
  return request === undefined || request.length === 0
    ? {}
    : { request: normalizePlacements(request) };
}

function providerDeclaration(provider: Provider<AuthMethods>) {
  return declarationSafe(
    () =>
      Effect.gen(function* () {
        const auth = new Map<string, unknown>();
        for (const [name, method] of Object.entries(provider.auth)) {
          switch (method._tag) {
            case "secrets":
              auth.set(name, {
                type: "secrets",
                label: method.label,
                ...(method.guide === undefined ? {} : { guide: dedent(method.guide) }),
                fields: dedentFieldHelp(yield* jsonSchemaDocument(method.fields)),
                ...declaredExposure(method.exposure),
                ...declaredPlacements(method.request),
              });
              break;
            case "oauth2":
              auth.set(name, {
                type: "oauth2",
                ...method.config,
                ...(method.clientGuide === undefined
                  ? {}
                  : { clientGuide: dedent(method.clientGuide) }),
                response: dedentFieldHelp(yield* jsonSchemaDocument(method.response)),
                ...declaredExposure(method.exposure),
                ...declaredPlacements(method.request),
              });
              break;
          }
        }
        return yield* Schema.decodeUnknownEffect(DeclaredProvider)({
          name: provider.name,
          auth: Object.fromEntries(auth),
          ...(provider.hosts === undefined ? {} : { hosts: [...new Set(provider.hosts)].sort() }),
        });
      }),
    `Account provider "${provider.name}" has an invalid declaration`,
  );
}

function declaredSlots(slots: AccountSlots) {
  return Effect.gen(function* () {
    const accounts = new Map<string, DeclaredAccountSlots[string]>();
    for (const [slot, selection] of Object.entries(slots)) {
      const provider = selection instanceof ManyAccounts ? selection.provider : selection;
      accounts.set(slot, {
        cardinality: selection instanceof ManyAccounts ? "many" : "one",
        definition: yield* providerDeclaration(provider),
        ...(provider.health === undefined ? {} : { health: true }),
      });
    }
    return Object.fromEntries(accounts);
  });
}

function requirements(
  slots: ScopedSlots,
  sql: boolean,
  events: Readonly<Record<string, AppEvent>> | undefined,
  icons: AppIcons | undefined,
) {
  return Effect.gen(function* () {
    return yield* Schema.decodeUnknownEffect(DeclaredRequirements)({
      accounts: { app: yield* declaredSlots(slots.app), user: yield* declaredSlots(slots.user) },
      capabilities: {
        skills: true,
        toolIndex: true,
        skillSources: true,
        skillSelection: true,
        scheduledTools: true,
        sharedDefinitions: true,
      },
      ...(sql ? { sql: true } : {}),
      ...(events === undefined || Object.keys(events).length === 0
        ? {}
        : {
            events: yield* declarationSafe(
              () => declaredEvents(events),
              "The app's event declarations are invalid",
            ),
          }),
      ...(icons === undefined ? {} : { icons }),
    }).pipe(
      Effect.mapError((cause) =>
        declarationInvalid("The app's account declarations are invalid", cause),
      ),
    );
  });
}

function canonical(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * What matching an account to its slot compares: the provider without its hosts, placements and
 * setup help. The host sends each account's granted hosts and placements, which can differ from
 * the app's declaration. Help is not part of the provider, and a host whose protocol predates a
 * help key drops it.
 */
function comparable(provider: DeclaredProvider): JsonValue {
  const { hosts: _hosts, ...defined } = withoutHelp(provider);
  return {
    ...defined,
    auth: Object.fromEntries(
      Object.entries(defined.auth).map(([name, { request: _request, ...method }]) => [
        name,
        method,
      ]),
    ),
  };
}

type BoundSlots = BoundAccounts<AccountSlots>;

const declaredComparisons = new WeakMap<DeclaredProvider, string>();
const declaredComparison = (provider: DeclaredProvider) => {
  const known = declaredComparisons.get(provider);
  if (known !== undefined) return known;
  const computed = canonical(comparable(provider));
  declaredComparisons.set(provider, computed);
  return computed;
};

const declaredRequirements = new WeakMap<object, Map<boolean, DeclaredRequirements>>();
const memoizedRequirements = (
  app: object,
  slots: ScopedSlots,
  sql: boolean,
  events: Readonly<Record<string, AppEvent>> | undefined,
  icons: AppIcons | undefined,
) => {
  const known = declaredRequirements.get(app)?.get(sql);
  if (known !== undefined) return Effect.succeed(known);
  return requirements(slots, sql, events, icons).pipe(
    Effect.tap((declared) =>
      Effect.sync(() => {
        const bySql = declaredRequirements.get(app) ?? new Map<boolean, DeclaredRequirements>();
        bySql.set(sql, declared);
        declaredRequirements.set(app, bySql);
      }),
    ),
  );
};

/**
 * Every skill without its files, and the named one whole. Undefined when that one's stored files
 * are gone or no longer what the index says.
 */
const selectSkill = Effect.fnUntraced(
  function* (skills: readonly AppSkillSource[], name: string | undefined, deferral: SkillDeferral) {
    const index: SkillIndexEntry[] = [];
    const selected: AppSkillSource[] = [];
    for (const skill of skills) {
      const { files, ...rest } = skill;
      const later = deferredFiles(files);
      if (later !== undefined) {
        if (!later.unchanged(deferral)) return undefined;
        const metadata = yield* Schema.decodeUnknownEffect(AppSkillMetadata)(rest);
        index.push({ ...metadata, digest: later.digest });
        if (metadata.name !== name) continue;
        const loaded = yield* later.load(deferral);
        if (loaded === undefined || (yield* skillFilesDigest(loaded)) !== later.digest)
          return undefined;
        selected.push({ ...metadata, files: loaded });
        continue;
      }
      const whole = yield* Schema.decodeUnknownEffect(AppSkillSource)(skill);
      const { files: known, ...metadata } = whole;
      index.push({ ...metadata, digest: yield* skillFilesDigest(known) });
      if (whole.name === name) selected.push(whole);
    }
    if (new Set(index.map((entry) => entry.name)).size !== index.length)
      return yield* new HostDeclarationInvalid();
    return { index, skills: selected };
  },
  Effect.mapError(() => new HostDeclarationInvalid()),
);

const decodedFiles = new WeakMap<readonly unknown[], readonly SkillFile[]>();
const skillFiles = (files: HostContext["files"]) => {
  if (files === undefined) return Effect.succeed([]);
  const known = decodedFiles.get(files);
  if (known !== undefined) return Effect.succeed(known);
  return Schema.decodeUnknownEffect(Schema.Array(SkillFile))(files).pipe(
    Effect.tap((decoded) => Effect.sync(() => decodedFiles.set(files, decoded))),
    Effect.mapError(() => new HostDeclarationInvalid()),
  );
};

/** Bind one scope's supplied accounts to its declared slots. Every slot must be supplied. */
function bindScope(
  slots: AccountSlots,
  declarations: DeclaredAccountSlots,
  selected: ResolvedAccountSlots,
) {
  return Effect.gen(function* () {
    if (Object.keys(selected).some((slot) => !Object.hasOwn(slots, slot))) {
      return yield* Effect.fail(new HostAccountsInvalid());
    }
    const bound = new Map<string, BoundSlots[string]>();
    for (const [slot, selection] of Object.entries(slots)) {
      const requirement = Object.hasOwn(declarations, slot) ? declarations[slot] : undefined;
      const supplied = Object.hasOwn(selected, slot) ? selected[slot] : undefined;
      if (requirement === undefined || supplied === undefined)
        return yield* Effect.fail(new HostAccountsInvalid());
      const provider = selection instanceof ManyAccounts ? selection.provider : selection;
      const many = selection instanceof ManyAccounts;
      if (many !== Array.isArray(supplied)) return yield* Effect.fail(new HostAccountsInvalid());
      const accounts = Array.isArray(supplied) ? supplied : [supplied];
      const ids = new Set<string>();
      const values = [];
      for (const account of accounts) {
        if (ids.has(account.id)) return yield* Effect.fail(new HostAccountsInvalid());
        ids.add(account.id);
        if (
          canonical(comparable(account.provider)) !== declaredComparison(requirement.definition) ||
          !Object.hasOwn(provider.auth, account.method)
        )
          return yield* Effect.fail(new HostAccountsInvalid());
        const method = provider.auth[account.method];
        if (method === undefined) return yield* Effect.fail(new HostAccountsInvalid());
        const fields = yield* Schema.decodeUnknownEffect(
          method._tag === "secrets" ? method.fields : method.response,
        )(account.fields);
        const granted = Object.hasOwn(account.provider.auth, account.method)
          ? account.provider.auth[account.method]?.request
          : undefined;
        values.push(withPlacements({ id: account.id, method: account.method, fields }, granted));
      }
      if (many) bound.set(slot, values);
      else {
        const account = values[0];
        if (account === undefined) return yield* Effect.fail(new HostAccountsInvalid());
        bound.set(slot, account);
      }
    }
    return Object.fromEntries(bound);
  });
}

/**
 * Bind an invocation's accounts by scope: `ctx.app.accounts` always, and `ctx.user.accounts` when
 * the invocation has a caller. Without `user` accounts the context has no `user`.
 */
function bindAccounts(
  slots: ScopedSlots,
  declarations: DeclaredRequirements,
  context: HostContext,
) {
  return safe(
    () =>
      Effect.gen(function* () {
        const selected = yield* Schema.decodeUnknownEffect(ResolvedAccounts)(
          Redacted.value(context.accounts),
        );
        const app = yield* bindScope(slots.app, declarations.accounts.app, selected.app);
        if (selected.user === undefined) return { app: { accounts: app } };
        const user = yield* bindScope(slots.user, declarations.accounts.user, selected.user);
        return { app: { accounts: app }, user: { accounts: user } };
      }),
    new HostAccountsInvalid(),
  );
}

/** The bound accounts events may be attributed to by default: the caller's, never the app's. */
const userAccountIds = (bound: { readonly user?: { readonly accounts: BoundSlots } }) =>
  Object.values(bound.user?.accounts ?? {}).flatMap((selected) =>
    (Array.isArray(selected) ? selected : [selected]).map(
      (account: { readonly id: string }) => account.id,
    ),
  );

/**
 * The lifetime of an invocation's `ctx.fetch` and `ctx.cache`: the invocation, then every task it
 * handed to the host's background runner, an app cache refresh or work done after the reply (see
 * `AfterReply`). Those tasks outlive the reply: loaders such as remote skill and tool catalogs
 * fetch with the author's `ctx.fetch`, and the MCP helper keeps a session in the app's cache once
 * its call has answered. The host ends them by draining or cancelling its cache session. The signal
 * aborts once the invocation has ended, by `signal` or by its scope closing, and no task it handed
 * off is still running.
 */
const fetchLifetime = (signal: AbortSignal, background: HostCache["background"]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      let refreshes = 0;
      let ended = false;
      const settle = () => {
        if (ended && refreshes === 0) controller.abort();
      };
      const end = () => {
        ended = true;
        settle();
      };
      signal.addEventListener("abort", end, { once: true });
      if (signal.aborted) end();
      const settled = Effect.sync(() => {
        refreshes -= 1;
        settle();
      });
      return {
        signal: controller.signal,
        close: () => {
          signal.removeEventListener("abort", end);
          end();
        },
        /** Counted from the hand-off, so a refresh that has not started yet keeps the fetch. */
        background: (task: Effect.Effect<void, unknown>) =>
          Effect.suspend(() => {
            refreshes += 1;
            return background(task.pipe(Effect.ensuring(settled))).pipe(
              Effect.onError(() => settled),
            );
          }),
      };
    }),
    (lifetime) => Effect.sync(lifetime.close),
  );

const accountGenerations = (
  accounts: Redacted.Redacted<ResolvedAccounts>,
): ReadonlyMap<string, number> => {
  const decoded = Schema.decodeUnknownOption(ResolvedAccounts)(Redacted.value(accounts));
  if (Option.isNone(decoded)) return new Map();
  return new Map(
    scopedSlots(decoded.value)
      .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
      .map((account) => [account.id, account.generation] as const),
  );
};

function dispatch(
  app: unknown,
  request: HostRequest,
  context: HostContext,
  signal: AbortSignal,
  /** Events this invocation emits. The handler sends them only when it succeeds. */
  emitted: EmittedEvent[],
): Effect.Effect<JsonValue, HostError> {
  return Effect.scoped(
    Effect.gen(function* () {
      if (!isApp(app))
        return yield* Effect.fail(
          declarationInvalid("The app module's default export is not an app created by defineApp"),
        );
      const native = toEffectApp(app);
      const secrets = accountSecrets(context.accounts);
      const ownsSql = hasMigrations(context.files ?? []);
      const declared = yield* memoizedRequirements(
        app,
        native.accounts,
        ownsSql,
        native.events,
        native.icons,
      );
      if (request.operation === "requirements")
        return yield* safe(
          () => Schema.decodeUnknownEffect(JsonValue)(declared),
          new HostDeclarationInvalid(),
        );
      if (request.operation === "migrate") {
        if (!ownsSql) return yield* new HostOperationNotFound();
        const storage = context.storage;
        if (storage === undefined)
          return yield* new HostOperationFailed(
            failureDetail(new Error("This host gave the app no SQL storage."), secrets),
          );
        const sources = yield* skillFiles(context.files);
        const applied = yield* migrate(storage, sources).pipe(
          Effect.mapError((error) => new HostOperationFailed(failureDetail(error, secrets))),
          Effect.withSpan("app.sql.migrate"),
        );
        return yield* safe(
          () => Schema.decodeUnknownEffect(JsonValue)(applied),
          new HostOutputInvalid(),
        );
      }
      const lifetime = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const invocationSignal = AbortSignal.any([signal, lifetime.signal]);
      /** One invocation's `ctx.sql`. Without migrations it explains that the app has no database. */
      const storage = context.storage;
      const sqlSession = (step?: StepReplay) =>
        !ownsSql
          ? Effect.succeed({ reader: noDatabase, writer: noDatabase })
          : storage === undefined
            ? Effect.fail(
                new HostOperationFailed(
                  failureDetail(new Error("This host gave the app no SQL storage."), secrets),
                ),
              )
            : Effect.acquireRelease(
                Effect.sync(() =>
                  authorSql(storage, {
                    signal: invocationSignal,
                    emitted,
                    ...(step === undefined ? {} : { step }),
                  }),
                ),
                (session) => Effect.sync(session.close),
              );
      const deadline =
        context.deadline === undefined
          ? undefined
          : yield* safe(
              () => Schema.decodeUnknownEffect(InvocationDeadline)(context.deadline),
              new HostInputInvalid(),
            );
      if (context.callerSession !== undefined)
        yield* safe(
          () => Schema.decodeUnknownEffect(CallerSessionName)(context.callerSession),
          new HostInputInvalid(),
        );
      const withinDeadline = <A, E>(work: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          if (deadline === undefined) return yield* work;
          const remaining = deadline - (yield* Clock.currentTimeMillis);
          if (remaining <= 0)
            return yield* new WorkflowFailure({ reason: "engine", retryable: true });
          const result = yield* work.pipe(
            Effect.timeout(remaining),
            Effect.catchTag("TimeoutError", () =>
              Effect.fail(new WorkflowFailure({ reason: "engine", retryable: true })),
            ),
          );
          if ((yield* Clock.currentTimeMillis) >= deadline)
            return yield* new WorkflowFailure({ reason: "engine", retryable: true });
          return result;
        });
      if (request.operation === "account-check")
        return yield* checkAccount(
          native.accounts,
          declared,
          request.requirement,
          context,
          invocationSignal,
          deadline,
        ).pipe(withinDeadline);
      let running: InvocationTelemetry | undefined;
      const delivery: ElicitationHandler = (request, signal) =>
        Effect.suspend(() =>
          running !== undefined && context.elicitation !== undefined
            ? context
                .elicitation(request, signal)
                .pipe(
                  owned("person", "app.tool.elicitation"),
                  Effect.provideContext(running.context),
                )
            : Effect.fail(new ElicitationFailed({ reason: "unavailable" })),
        );
      const unavailableWorkflow = () =>
        Effect.fail(new WorkflowFailure({ reason: "unavailable", retryable: false }));
      const telemetry = yield* captureTelemetry;
      const control = <A, E>(operation: string, work: Effect.Effect<A, E>) =>
        work.pipe(
          owned("executor", workflowControlSpan, {
            attributes: { "executor.workflow.operation": operation },
          }),
        );
      const workflowControls: WorkflowControls = {
        start: toPromise(
          (input) =>
            control(
              "start",
              context.workflowControls === undefined
                ? unavailableWorkflow()
                : context.workflowControls.start(input),
            ),
          invocationSignal,
          telemetry.context,
        ),
        get: toPromise(
          (input) =>
            control(
              "get",
              context.workflowControls === undefined
                ? unavailableWorkflow()
                : context.workflowControls.get(input),
            ),
          invocationSignal,
          telemetry.context,
        ),
        list: toPromise(
          (input) =>
            control(
              "list",
              context.workflowControls === undefined
                ? unavailableWorkflow()
                : context.workflowControls.list(input),
            ),
          invocationSignal,
          telemetry.context,
        ),
        terminate: toPromise(
          (input) =>
            control(
              "terminate",
              context.workflowControls === undefined
                ? unavailableWorkflow()
                : context.workflowControls.terminate(input),
            ),
          invocationSignal,
          telemetry.context,
        ),
      };
      const workflowReads: WorkflowReads = {
        get: workflowControls.get,
        list: workflowControls.list,
      };
      const files = yield* skillFiles(context.files);
      let cacheCommands = 0;
      const deferral = skillsRead();
      const hostCache = context.cache ?? unavailableCache;
      const fetching = yield* fetchLifetime(signal, hostCache.background);
      const bound = {
        cache: authorCache(
          {
            ...hostCache,
            transport: (command) => {
              cacheCommands += 1;
              return hostCache.transport(command);
            },
            background: fetching.background,
          },
          Redacted.value(context.accounts),
          fetching.signal,
          telemetry.context,
          deadline,
          deferral,
        ),
        files,
        ...(yield* bindAccounts(native.accounts, declared, context).pipe(
          Effect.withSpan("app.accounts.bind"),
        )),
        workflows: workflowReads,
        signal: invocationSignal,
        fetch: yield* appInvocationFetch(fetching.signal),
        elicit: makeElicit(delivery, invocationSignal, telemetry.context),
      };
      const attributable = userAccountIds(bound);
      const accountIds = [
        ...Object.values(bound.app.accounts).flatMap((selected) =>
          (Array.isArray(selected) ? selected : [selected]).map(
            (account: { readonly id: string }) => account.id,
          ),
        ),
        ...attributable,
      ];
      const emitter = (sourceAccount?: string) =>
        makeEmitter({
          events: native.events ?? {},
          accounts: accountIds,
          attributable,
          ...(sourceAccount === undefined ? {} : { sourceAccount }),
          emitted,
        });
      const definition = yield* evaluationSafe(native.evaluate(bound), secrets).pipe(
        Effect.withSpan("app.evaluate"),
      );
      if (request.operation === "skills") {
        const declared =
          definition.skills ??
          (yield* folderSkillsEffect({ files }).pipe(
            Effect.mapError(() => new HostDeclarationInvalid()),
          ));
        const source = definition.dynamicSkills;
        const before = cacheCommands;
        const load =
          source === undefined
            ? Effect.succeed([])
            : evaluationSafe(Effect.suspend(source.list), secrets).pipe(
                Effect.withSpan("app.skills.load"),
              );
        const complete = Effect.fnUntraced(function* (dynamic: readonly AppSkillSource[]) {
          const authored = new Set([...declared, ...dynamic].map((skill) => skill.name));
          const routed = (yield* routerSkills(definition.tools).pipe(
            Effect.withSpan("app.skills.routers"),
          )).filter((skill) => !authored.has(skill.name));
          return [...declared, ...dynamic, ...routed];
        });
        const answered = () => ({
          dynamic: source !== undefined,
          cached: source !== undefined && cacheCommands > before,
        });
        const { select } = request;
        if (select !== undefined) {
          const selection = load.pipe(
            Effect.flatMap(complete),
            Effect.flatMap((skills) => selectSkill(skills, select.name, deferral)),
          );
          const answer = yield* readDeferring(deferral, true, selection);
          if (answer === undefined) return yield* new HostDeclarationInvalid();
          return { ...answer, ...answered() };
        }
        const skills = yield* readDeferring(
          deferral,
          false,
          load.pipe(
            Effect.flatMap(complete),
            Effect.flatMap((all) =>
              Schema.decodeUnknownEffect(AppSkills)(all).pipe(
                Effect.mapError(() => new HostDeclarationInvalid()),
              ),
            ),
          ),
        );
        return request.sources === true ? { skills, ...answered() } : skills;
      }
      if (request.operation === "workflows") {
        return yield* Effect.forEach(Object.entries(definition.workflows ?? {}), ([name, entry]) =>
          safe(
            () =>
              Effect.gen(function* () {
                return yield* Schema.decodeUnknownEffect(HostedWorkflow)({
                  name,
                  ...(entry.description === undefined ? {} : { description: entry.description }),
                  inputSchema: yield* jsonSchemaDocument(entry.input),
                  ...(entry.output === undefined
                    ? {}
                    : { outputSchema: yield* jsonSchemaDocument(entry.output) }),
                });
              }),
            new HostDeclarationInvalid(),
          ),
        );
      }
      if (request.operation === "workflow-validate" || request.operation === "workflow-run") {
        const entry =
          definition.workflows !== undefined && Object.hasOwn(definition.workflows, request.name)
            ? definition.workflows[request.name]
            : undefined;
        if (entry === undefined)
          return yield* new WorkflowFailure({ reason: "not_found", retryable: false });
        const input = yield* safe(
          () => Schema.decodeUnknownEffect(entry.input)(request.input),
          new WorkflowFailure({ reason: "input", retryable: false }),
        );
        if (request.operation === "workflow-validate")
          return yield* safe(
            () => Schema.decodeUnknownEffect(WorkflowValue)(input),
            new WorkflowFailure({ reason: "input", retryable: false }),
          );
        const execution = context.workflow;
        if (execution === undefined)
          return yield* new WorkflowFailure({ reason: "unavailable", retryable: false });
        const workflowContext = yield* makeWorkflowContext(
          execution,
          definition,
          (stepId, signal) =>
            Effect.gen(function* () {
              const current = yield* execution.resolve();
              const accounts = yield* safe(
                () => bindAccounts(native.accounts, declared, current),
                new WorkflowFailure({ reason: "credentials", retryable: false }),
              );
              return {
                context: {
                  ...accounts,
                  cache: authorCache(
                    context.cache ?? unavailableCache,
                    Redacted.value(current.accounts),
                    signal,
                    (yield* captureTelemetry).context,
                  ),
                  files,
                  fetch: yield* appInvocationFetch(signal),
                  signal,
                  runId: execution.runId,
                  stepId,
                  idempotencyKey: stepId,
                },
                secrets: accountSecrets(current.accounts),
              };
            }),
          invocationSignal,
        );
        const output = yield* workflowSafe(entry.run(workflowContext, input), secrets);
        const outputSchema = entry.output;
        const decoded =
          outputSchema === undefined
            ? output
            : yield* safe(
                () => Schema.decodeUnknownEffect(outputSchema)(output),
                new WorkflowFailure({
                  reason: "output",
                  retryable: false,
                  message: "The workflow's result does not match its declared output schema.",
                }),
              );
        return yield* safe(
          () => Schema.decodeUnknownEffect(WorkflowValue)(decoded),
          new WorkflowFailure({
            reason: "output",
            retryable: false,
            message:
              "The workflow returned a value that is not JSON, such as undefined, or is larger than 1 MiB. Return null for no result.",
          }),
        );
      }
      if (request.operation === "inspect") {
        const summary = request.detail === "summary";
        const catalog = yield* readCatalog(definition.tools, {
          summary,
          secrets,
          ...(request.tools === undefined ? {} : { wanted: new Set(request.tools) }),
          ...(request.scheduled === true ? { scheduled: true } : {}),
          schedules: (name) =>
            Object.entries(definition.schedules ?? {})
              .filter(([, schedule]) => schedule.tool === name)
              .map(([name, { tool: _tool, ...schedule }]) => ({ name, ...schedule })),
        }).pipe(Effect.withSpan("app.catalog.read"));
        const { tools, routers } = catalog;
        return yield* safe(
          () =>
            (request.definitions === "shared" &&
            !summary &&
            tools.every((tool): tool is HostedTool => "inputSchema" in tool)
              ? Schema.encodeEffect(HostedSharedCatalog)(shareCatalog({ tools, routers }))
              : Schema.encodeEffect(WireCatalog)(catalog)
            ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(JsonValue))),
          new HostDeclarationInvalid(),
        );
      }
      if (
        request.operation === "webhook-complete" ||
        request.operation === "webhook-validate" ||
        request.operation === "webhooks" ||
        request.operation === "webhook-register" ||
        request.operation === "webhook-handle" ||
        request.operation === "webhook-unregister"
      ) {
        const session = yield* sqlSession();
        return yield* dispatchWebhook(
          definition,
          request,
          {
            files,
            cache: bound.cache,
            app: bound.app,
            ...(bound.user === undefined ? {} : { user: bound.user }),
            workflows: workflowControls,
            signal: bound.signal,
            fetch: bound.fetch,
            sql: session.writer,
            events: emitter("sourceAccount" in request ? request.sourceAccount : undefined),
          },
          native.accounts,
        );
      }
      const toolName = request.operation === "call" ? request.tool : request.name;
      const requested =
        request.operation === "call"
          ? request.kind
          : request.operation === "query"
            ? "query"
            : "mutation";
      const resolveAccountHint =
        typeof request.input === "object" &&
        request.input !== null &&
        !Array.isArray(request.input) &&
        typeof (request.input as Record<string, unknown>).accountId === "string"
          ? ((request.input as Record<string, unknown>).accountId as string)
          : undefined;
      const location = locate(definition.tools, toolName);
      const tool =
        location === undefined
          ? undefined
          : location.kind === "operation"
            ? location.operation
            : yield* evaluationSafe(location.source.resolve(location.name), secrets).pipe(
                Effect.provideService(ResolveAccountHint, resolveAccountHint),
                Effect.withSpan("app.tool.resolve"),
              );
      if (tool === undefined)
        return yield* request.operation === "call"
          ? new HostToolNotFound()
          : new HostOperationNotFound();
      if (requested !== undefined && tool.kind !== requested)
        return yield* new HostKindMismatch({ tool: toolName, requested, actual: tool.kind });
      const kind = tool.kind === "query" ? "query" : "mutate";
      const input = yield* Effect.suspend(() =>
        Schema.decodeUnknownEffect(tool.input)(request.input),
      ).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.fail(inputInvalid(Cause.squash(cause), request.input)),
        ),
      );
      if (context.approval !== undefined) {
        const approved = yield* safe(
          () => Schema.decodeUnknownEffect(TrustedToolApproval)(context.approval),
          new HostInputInvalid(),
        );
        const decoded = yield* safe(
          () => Schema.decodeUnknownEffect(JsonValue)(input),
          new HostInputInvalid(),
        );
        if (
          approved.tool !== toolName ||
          !Schema.toEquivalence(JsonValue)(approved.input, decoded)
        ) {
          return yield* new HostInputInvalid();
        }
      } else if (tool.approval !== undefined) {
        const approval = tool.approval;
        const decision = yield* safe(
          () =>
            approval({ toolName, toolInput: input, signal: invocationSignal }).pipe(
              Effect.withSpan("app.tool.approval", {
                attributes: { "executor.tool.name": toolName },
              }),
              Effect.flatMap(Schema.decodeUnknownEffect(ApprovalDecision)),
            ),
          new HostToolPolicyFailed(),
        );
        yield* Match.value(decision).pipe(
          Match.when("approved", () => Effect.void),
          Match.when("denied", () => Effect.fail(new HostToolBlocked())),
          Match.when("user-approval", () =>
            safe(() => Schema.decodeUnknownEffect(JsonValue)(input), new HostInputInvalid()).pipe(
              Effect.flatMap((input) =>
                Effect.fail(
                  new HostToolApprovalRequired({
                    input,
                    elicitation: approvalElicitation(toolName, input),
                  }),
                ),
              ),
            ),
          ),
          Match.exhaustive,
        );
      }
      const replay =
        context.replay === undefined
          ? undefined
          : yield* safe(
              () => Schema.decodeUnknownEffect(WorkflowReplay)(context.replay),
              new HostInputInvalid(),
            );
      if (replay !== undefined && kind !== "mutate") return yield* new HostInputInvalid();
      const session = yield* sqlSession(replay);
      const execute = () =>
        Effect.gen(function* () {
          const output = yield* Effect.gen(function* () {
            running = yield* captureTelemetry;
            const fetch = yield* appInvocationFetch(fetching.signal);
            return yield* tool
              .run(
                {
                  ...bound,
                  fetch,
                  workflows: kind === "mutate" ? workflowControls : workflowReads,
                  sql: kind === "mutate" ? session.writer : session.reader,
                  ...(kind === "mutate" ? { events: emitter() } : {}),
                },
                input,
              )
              .pipe(
                Effect.provideService(
                  AfterReply,
                  context.cache === undefined ? undefined : fetching.background,
                ),
              );
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                running = undefined;
              }),
            ),
            Effect.catchCause((cause) => {
              if (Cause.hasInterrupts(cause)) return Effect.interrupt;
              const error = Cause.squash(cause);
              const provider = parseProviderError(error);
              const response = Schema.decodeUnknownOption(OpenapiResponseError)(error);
              const mcp = parseMcpError(error, secrets);
              const failure = Schema.decodeUnknownOption(ElicitationFailed)(error);
              const removed = Schema.is(HostToolNotFound)(error)
                ? request.operation === "call"
                  ? new HostToolNotFound()
                  : new HostOperationNotFound()
                : undefined;
              return Effect.fail(
                removed !== undefined
                  ? removed
                  : Option.isSome(provider)
                    ? leavingProviderError(provider.value, secrets, "call")
                    : Option.isSome(response)
                      ? new OpenapiResponseError({
                          code: response.value.code,
                          status: response.value.status,
                          message: response.value.message,
                          ...(response.value.recovery === undefined
                            ? {}
                            : { recovery: response.value.recovery }),
                        })
                      : Option.isSome(mcp)
                        ? mcp.value
                        : Option.isSome(failure)
                          ? failure.value
                          : new HostOperationFailed(failureDetail(error, secrets)),
              );
            }),
            Effect.withSpan("app.operation.execute", {
              attributes: { "executor.tool.name": toolName, "executor.operation": kind },
            }),
          );
          return yield* safe(
            () =>
              decodeToolOutput(tool.output, output).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)),
              ),
            new HostOutputInvalid(),
          );
        });
      return yield* withinDeadline(execute());
    }),
  ).pipe(
    Effect.provideService(AccountGenerations, accountGenerations(context.accounts)),
    Effect.provideService(CallerSession, context.callerSession),
  );
}

/**
 * Run one slot's provider check against the single account the host supplied, without evaluating
 * the app. Failures are attributed to that account. HTTP status failures from `decodeJson` are
 * classified like other provider responses; anything else means the check
 * could not verify it, and carries the app's own error message with account secrets replaced.
 * The check receives the invocation's deadline, after which the host stops waiting for it.
 */
function checkAccount(
  slots: ScopedSlots,
  declared: DeclaredRequirements,
  requirement: string,
  context: HostContext,
  signal: AbortSignal,
  deadline: number | undefined,
) {
  return Effect.gen(function* () {
    const scope = Object.hasOwn(slots.app, requirement)
      ? "app"
      : Object.hasOwn(slots.user, requirement)
        ? "user"
        : undefined;
    if (scope === undefined) return yield* new HostAccountsInvalid();
    const selection = slots[scope][requirement];
    const slot = Object.hasOwn(declared.accounts[scope], requirement)
      ? declared.accounts[scope][requirement]
      : undefined;
    if (selection === undefined || slot === undefined) return yield* new HostAccountsInvalid();
    const provider = selection instanceof ManyAccounts ? selection.provider : selection;
    const health = provider.health;
    if (health === undefined) return yield* new HostOperationNotFound();
    const accounts = yield* safe(
      () =>
        Effect.gen(function* () {
          const selected = yield* Schema.decodeUnknownEffect(ResolvedAccounts)(
            Redacted.value(context.accounts),
          );
          const supplied = selected[scope];
          if (supplied === undefined) return yield* new HostAccountsInvalid();
          return yield* bindScope(
            { [requirement]: provider },
            { [requirement]: { ...slot, cardinality: "one" } },
            supplied,
          );
        }),
      new HostAccountsInvalid(),
    ).pipe(Effect.withSpan("app.accounts.bind"));
    const account = accounts[requirement];
    if (account === undefined || !("id" in account)) return yield* new HostAccountsInvalid();
    const result = yield* Effect.suspend(() =>
      Effect.gen(function* () {
        return yield* health.run({
          account,
          fetch: yield* appInvocationFetch(signal),
          signal,
          ...(deadline === undefined ? {} : { deadline }),
        });
      }),
    ).pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterrupts(cause)) return Effect.interrupt;
        const error = Cause.squash(cause);
        const status = Schema.decodeUnknownOption(ResponseStatusError)(error);
        const classified = Option.isSome(status)
          ? Option.fromNullishOr(httpProviderError(status.value.status))
          : parseProviderError(error);
        const secrets = accountSecrets(context.accounts);
        return Effect.fail(
          Option.isSome(classified)
            ? leavingProviderError(accountProviderError(classified.value, account.id), secrets)
            : new HostOperationFailed(failureDetail(error, secrets)),
        );
      }),
      Effect.withSpan("app.account.check"),
    );
    return yield* safe(
      () =>
        Schema.decodeUnknownEffect(AccountCheckResult)(result ?? {}).pipe(
          Effect.flatMap(Schema.encodeEffect(AccountCheckResult)),
          Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)),
        ),
      new HostOutputInvalid(),
    );
  });
}

const errorStatus = Match.type<HostError>().pipe(
  Match.tagsExhaustive({
    ProviderError: () => 502,
    McpError: () => 502,
    SkillLoadFailed: () => 502,
    OpenapiResponseError: () => 502,
    WorkflowFailure: () => 422,
    HostRequestInvalid: () => 400,
    HostAccountsInvalid: () => 422,
    HostInputInvalid: () => 422,
    HostOperationNotFound: () => 404,
    HostKindMismatch: () => 409,
    HostToolNotFound: () => 404,
    HostToolBlocked: () => 403,
    HostToolApprovalRequired: () => 409,
    HostToolPolicyFailed: () => 500,
    HostOperationFailed: () => 500,
    DatabaseLimitExceeded: () => 422,
    DatabaseFieldReserved: () => 422,
    HostDeclarationInvalid: () => 500,
    HostEvaluationFailed: () => 500,
    HostOutputInvalid: () => 500,
    ElicitationFailed: () => 422,
  }),
);

export interface AppHandlerResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** Construct a lazy native result handler without double-encoding JSON at the isolated boundary. */
export const createAppResultHandler =
  (app: unknown) =>
  (request: Request, context: HostContext): Effect.Effect<AppHandlerResult> =>
    Effect.gen(function* () {
      if (request.method !== "POST") return yield* Effect.fail(new HostRequestInvalid());
      // oxlint-disable-next-line executor/authored-code-through-adapter -- the host's Request
      const input = yield* Effect.tryPromise({
        try: () => request.json(),
        catch: () => new HostRequestInvalid(),
      });
      const command = yield* Schema.decodeUnknownEffect(HostRequest)(input, {
        onExcessProperty: "error",
      }).pipe(Effect.mapError(() => new HostRequestInvalid()));
      yield* Effect.annotateCurrentSpan({
        "executor.operation": command.operation,
        ...(command.operation === "call" ? { "executor.tool.name": command.tool } : {}),
      });
      let toolError = false;
      const emitted: EmittedEvent[] = [];
      const value = yield* dispatch(app, command, context, request.signal, emitted).pipe(
        Effect.provideService(ToolResultObservation, {
          failed: () => {
            toolError = true;
          },
        }),
        Effect.tapError((error) =>
          (error._tag === "HostEvaluationFailed" ||
            error._tag === "HostOperationFailed" ||
            error._tag === "HostDeclarationInvalid") &&
          error.errorName !== undefined
            ? Effect.annotateCurrentSpan({
                "error.type": error.errorName,
                ...(error.source === undefined ? {} : { "executor.failure.source": error.source }),
                ...(error.code === undefined ? {} : { "executor.failure.code": error.code }),
              })
            : Effect.void,
        ),
        command.operation === "call" ||
          command.operation === "query" ||
          command.operation === "mutate"
          ? timedInvocation(command.operation)
          : Effect.withSpan(`app.${command.operation}`),
      );
      if (toolError)
        yield* Effect.annotateCurrentSpan({
          "executor.outcome": "failed",
          "error.type": "McpToolError",
        });
      return {
        status: 200,
        body: {
          ok: true,
          value,
          ...(toolError ? { toolError: true } : {}),
          ...(emitted.length === 0 ? {} : { events: emitted }),
        },
      };
    }).pipe(
      Effect.catch((error) =>
        Schema.encodeEffect(HostError)(error).pipe(
          Effect.map((encoded) => ({
            status: errorStatus(error),
            body: { ok: false, error: encoded },
          })),
          Effect.orDie,
        ),
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logError("The app's request failed unexpectedly").pipe(
              Effect.andThen(
                Schema.encodeEffect(HostError)(
                  declarationInvalid(
                    "The app failed while it was loaded",
                    Cause.squash(cause),
                    accountSecrets(context.accounts),
                  ),
                ),
              ),
              Effect.map((error) => ({ status: 500, body: { ok: false, error } })),
              Effect.orDie,
            ),
      ),
    );

/** Construct a lazy native handler; requirements never evaluate the app factory. */
export const createAppHandler = (app: unknown): AppHandler => {
  const handle = createAppResultHandler(app);
  return (request, context) =>
    handle(request, context).pipe(
      Effect.map(({ status, body }) => Response.json(body, { status })),
    );
};
