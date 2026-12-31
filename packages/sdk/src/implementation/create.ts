import { WebhookSourceHost } from "../contracts/webhooks.ts";
import { makeWebhookSources, type Suspended } from "./webhook-sources.ts";
import { WorkflowHost } from "../contracts/workflow-runtime.ts";
import { RepositoryHost } from "../contracts/source.ts";
import { StorageHost } from "../contracts/storage.ts";
import { PrefetchHost } from "../contracts/tools.ts";
import { AppListHost } from "../contracts/apps.ts";
import { gitSourceStorage } from "./git-sources.ts";
import { makeSourceComparison } from "./source-comparison.ts";
import { makeRegistry } from "./registry.ts";
import { remoteRegistry } from "./remote-registry.ts";
import { aesGcmCredentials } from "./credentials.ts";
import { PublicListingIconsHost, hostedExecutorOrigin } from "../contracts/registry.ts";
import { defaultToolListingPolicy } from "../contracts/declarations.ts";
import { storedApp } from "./stored-apps.ts";
import { initializeAppRepository, recoverAppRepositories } from "./initial-source.ts";
import { makeWorkflowRuns } from "./workflows.ts";
import { Effect, Semaphore } from "effect";
import type { Digest, SecureRandom } from "effect/crypto";
import { hostCrypto } from "./host-crypto.ts";
import type { Executor, ExecutorOptions, RemoteExecutorOptions } from "../contracts/executor.ts";
import { AppId, CredentialsError, NotImplemented, StorageError } from "../contracts/shared.ts";
import { makeWebhooks } from "./webhooks.ts";
import { makeAppData } from "./app-storage.ts";
import { makeAccountConnections } from "./account-connections.ts";
import { makeAccounts, storedAccountMetadata } from "./accounts.ts";
import { makeAccountHealth } from "./account-health.ts";
import { makeAppList, makeApps } from "./apps.ts";
import { browserErasures } from "./browser-erasure.ts";
import { makeOwners } from "./owners.ts";
import { makeSchedules } from "./schedules.ts";
import { makeTools } from "./tools.ts";
import { makeSkillsPrefetch } from "./skill-prefetch.ts";
import { makeSkills } from "./skills.ts";
import { toEffectRuntime, withTracedPuts } from "./runtime.ts";
import { database } from "./database.ts";
import { makeOAuth } from "./oauth.ts";
import { makeDeclarationCache, makeDeclarations } from "./declarations.ts";
import { makeListings } from "./listings.ts";
import { makeToolSearch } from "./tool-search.ts";
import { makeEvents } from "./events.ts";
import { AppEventSink, RuntimeProtocolFailed, type Runtime } from "../contracts/runtime.ts";

export const createExecutor = (
  options: ExecutorOptions,
): Effect.Effect<Executor, CredentialsError, SecureRandom.SecureRandom | Digest.Digest> =>
  Effect.gen(function* () {
    const crypto = yield* hostCrypto;
    const credentials =
      options.credentials ?? (yield* aesGcmCredentials(options.secret, globalThis.crypto));
    const db = database(options.database);
    const erasures = browserErasures(db, options.managedBrowser);
    const beside = (work: Effect.Effect<void>) =>
      options.background === undefined
        ? work
        : options
            .background(work)
            .pipe(Effect.flatMap((started) => (started ? Effect.void : work)));
    const cleanDeleted = (id: string) =>
      options.database.reactivity.inTransaction.pipe(
        Effect.flatMap((inside) => (inside ? Effect.void : beside(erasures.attempt(id)))),
      );
    const onePass = <Args extends readonly unknown[]>(
      work: (...args: Args) => Effect.Effect<void>,
    ) => {
      const running = Semaphore.makeUnsafe(1);
      return (...args: Args) =>
        running
          .withPermitsIfAvailable(1)(work(...args))
          .pipe(Effect.asVoid);
    };
    const blobs = withTracedPuts(options.blobs);
    const sources = gitSourceStorage(options.git);
    const origin = options.origin ?? hostedExecutorOrigin;
    const catalog = makeRegistry(
      options.registry ?? remoteRegistry(hostedExecutorOrigin),
      origin,
      db,
      sources,
      blobs,
    );
    const toolListings = { ...defaultToolListingPolicy, ...options.cache?.toolListings };
    const cache = options.cache?.memory ?? makeDeclarationCache();
    const events = makeEvents({
      db,
      credentials,
      options: options.events,
      background: options.background,
    });
    const sink: typeof AppEventSink.Service = {
      emitted: (input) =>
        events
          .record({ app: AppId.make(input.app), accounts: input.accounts, events: input.events })
          .pipe(
            Effect.tapError(() => Effect.logError("Emitted app events could not be saved")),
            Effect.mapError(() => new RuntimeProtocolFailed({ reason: "data" })),
          ),
    };
    const base = toEffectRuntime(options.runtime, options.blobs, cache);
    const runtime: Runtime = {
      ...base,
      call: (input) => base.call(input).pipe(Effect.provideService(AppEventSink, sink)),
      mutate: (input) => base.mutate(input).pipe(Effect.provideService(AppEventSink, sink)),
      webhook: (input) => base.webhook(input).pipe(Effect.provideService(AppEventSink, sink)),
    };
    const firstPartyClients = new Map(
      (options.oauth?.firstPartyClients ?? []).map((client) => [client.id, client] as const),
    );
    const oauth = makeOAuth(
      db,
      credentials,
      crypto,
      options.oauth,
      options.hooks,
      options.background,
    );
    const declarations = makeDeclarations({
      cache,
      durable: options.cache?.durable,
      background: options.background,
      resolveAccount: oauth.resolveSelected,
      accountsUsable: oauth.usableAll,
      accountsUsableEach: oauth.usableEach,
      crypto,
      lifecycle: options.hooks,
      hostApi: options.hostApi,
    });
    const workflows = makeWorkflowRuns(
      options.database,
      runtime,
      oauth.resolveSelected,
      credentials,
      crypto,
      declarations,
      options.workflows,
    );
    const webhooks = makeWebhooks(
      options.database,
      runtime,
      oauth.resolveSelected,
      credentials,
      crypto,
      options.webhookOrigin ?? options.origin,
      declarations,
      workflows.controls,
      options.hooks,
    );
    const apps = {
      ...makeApps(
        db,
        runtime,
        crypto,
        sources,
        options.git,
        catalog.reads,
        blobs,
        options.markdown,
        options.refusedBrowserHost ?? (() => Effect.succeed(undefined)),
        options.hooks,
      ),
      compareSources: makeSourceComparison({
        db,
        blobs,
        sources,
        room: cache.room,
        policy: toolListings.room,
      }),
      workflows: { list: workflows.definitions },
      workflowRuns: workflows.runs,
      pinnedWorkflowRuns: workflows.pinnedRuns,
    };
    const search = makeToolSearch({ store: options.database.toolSearch, crypto });
    const tools = makeTools(
      options.database,
      oauth,
      firstPartyClients,
      runtime,
      credentials,
      crypto,
      makeListings({
        cache,
        background: options.background,
        declarations,
        resolveAccount: oauth.resolveSelected,
        policy: toolListings,
        search,
      }),
      workflows.controls,
      options.hooks,
    );
    const connections = makeAccountConnections(db, credentials, crypto, options.hooks);
    const { add, replaceCredentials, ...accountOperations } = makeAccounts(
      db,
      credentials,
      crypto,
      options.hooks,
      oauth.revokeRemoved,
    );
    const { checkCredentials, ...accountHealth } = makeAccountHealth(
      db,
      runtime,
      oauth,
      firstPartyClients,
      apps.list,
      options.hostApi,
    );
    const schedules = makeSchedules(
      options.database,
      apps,
      tools,
      credentials,
      crypto,
      options.hooks,
    );
    const webhookSources = makeWebhookSources(db, crypto, options.hooks, {
      webhooks: webhooks.webhooks,
      managedUnlessStopped: webhooks.managedUnlessStopped,
      liveDefinitions: webhooks.liveDefinitions,
      retarget: webhooks.retarget,
      createManaged: webhooks.createManaged,
      removeManaged: webhooks.removeManaged,
      accountNeedingReconnect: tools.accountNeedingReconnect,
    });
    const activated = (app: AppId) =>
      schedules
        .activated(app)
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning(
              "Kept saved schedules: the activated version was not evaluated",
              error,
            ),
          ),
        );
    const owners = makeOwners(db, oauth.revokeGrant, options.ownerRevocationBudget);
    const renewWatchers = onePass((suspended?: Suspended) =>
      webhooks
        .renewWatchers(suspended)
        .pipe(Effect.catch(() => Effect.logWarning("Browser watcher renewal failed"))),
    );
    const retryErasures = onePass(() => erasures.retry);
    return {
      [WebhookSourceHost]: {
        tick: (limit, suspended) =>
          webhookSources
            .tick(limit, suspended)
            .pipe(
              Effect.tap(() =>
                options.managedBrowser
                  ? beside(renewWatchers(suspended)).pipe(Effect.andThen(beside(retryErasures())))
                  : Effect.void,
              ),
            ),
        nextWake: options.managedBrowser
          ? Effect.all([webhooks.nextRenewal, erasures.nextRetry]).pipe(
              Effect.map(
                (times) =>
                  times
                    .filter((time) => time !== null)
                    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
              ),
            )
          : Effect.succeed(null),
      },
      [WorkflowHost]: workflows.host,
      [RepositoryHost]: {
        request: (input, request) =>
          Effect.gen(function* () {
            const app = yield* storedApp(db, input);
            yield* initializeAppRepository(db, sources, blobs, app);
            return yield* options.git.request(app.code, request);
          }),
        recover: recoverAppRepositories({
          database: options.database,
          sources,
          blobs,
        }),
      },
      [StorageHost]: {
        transaction: (effect) =>
          db.transaction(effect).pipe(
            Effect.withSpan("storage.transaction"),
            Effect.catchTag("SqlError", () => new StorageError()),
          ),
        read: options.database.reactivity.read,
        write: options.database.reactivity.write,
      },
      [PrefetchHost]: {
        invocation: tools.prefetchInvocation,
        searchable: tools.prefetchSearchable,
        skills: makeSkillsPrefetch(db, declarations),
      },
      [AppListHost]: makeAppList(db),
      [PublicListingIconsHost]: catalog.listingIcons,
      scheduler: schedules.dispatcher,
      events,
      schedules: schedules.operations,
      accounts: {
        ...accountOperations,
        remove: (input) =>
          accountOperations.remove(input).pipe(Effect.tap(() => cleanDeleted(input.account))),
        ...accountHealth,
        revocation: (input) =>
          storedAccountMetadata(db, input.account, input.owner).pipe(
            Effect.flatMap((account) => oauth.revocation(account.id)),
            Effect.withSpan("sdk.accounts.revocation"),
          ),
      },
      managedAccounts: { add, replaceCredentials },
      brokeredAccounts: oauth.brokeredAccounts,
      accountConnections: {
        ...connections,
        ...oauth.connections,
        findOAuth: (input) =>
          Effect.flatMap(oauth.findOAuth(input), ({ redirectUri, ...found }) =>
            Effect.map(connections.get(found), (connection) => ({ ...connection, redirectUri })),
          ),
      },
      oauthClients: oauth.clients,
      apps: {
        ...apps,
        deploy: (input) =>
          apps
            .deploy(input)
            .pipe(
              Effect.tap(({ app, version }) =>
                app.activeVersion === version.id ? activated(app.id) : Effect.void,
              ),
            ),
        deployChecked: (input, beforeWrite) =>
          apps
            .deployChecked(input, beforeWrite)
            .pipe(
              Effect.tap(({ app, version }) =>
                app.activeVersion === version.id ? activated(app.id) : Effect.void,
              ),
            ),
        deployReplacing: (input, accept) =>
          apps
            .deployReplacing(input, accept)
            .pipe(
              Effect.tap(({ app, version }) =>
                app.activeVersion === version.id ? activated(app.id) : Effect.void,
              ),
            ),
        activate: (input) => apps.activate(input).pipe(Effect.tap((app) => activated(app.id))),
        checkCredentials,
      },
      owners: {
        ...owners,
        remove: (input) => owners.remove(input).pipe(Effect.tap(() => cleanDeleted(input.owner))),
      },
      publications: catalog.publications,
      registry: catalog.registry,
      skills: makeSkills(db, runtime, crypto, declarations, blobs),
      webhooks: {
        ...webhooks.webhooks,
        sources: webhookSources.sources,
        link: webhookSources.link,
        configureSource: webhookSources.configureSource,
        unlink: webhookSources.unlink,
      },
      webhookSetup: webhooks.webhookSetup,
      appData: makeAppData(
        options.database,
        oauth.resolveSelected,
        runtime,
        options.hostApi,
        workflows.controls,
      ),
      tools: { ...tools, search: search.page },
    };
  });

export const createRemoteExecutor = (
  _options: RemoteExecutorOptions,
): Effect.Effect<Executor, NotImplemented> =>
  Effect.fail(new NotImplemented({ operation: "createRemoteExecutor" }));
