import { hostedAppCapabilities } from "@executor-js/hosted-server/app-management";
import { executorSelfHostApiDocument } from "../contracts/api.ts";
import { makeRegistryStorage } from "@executor-js/app-registry";
import { publishingDomain } from "../contracts/config.ts";
import { selfHostPublishers } from "./publishers.ts";
import { AppGitOrigins, AppManagementHost } from "@executor-js/app-management";
import {
  expireIdleAgentGrants,
  runStartupDataSteps,
  startupAppsHostContractRebuild,
} from "@executor-js/app-management/data-steps";
import { SelfHostAuth, selfHostAuth } from "../auth.ts";
import { SelfHostMemberDeparted, type MemberDeparted } from "./member-departure.ts";
import {
  appsHostPlane,
  endLinksAfterDeparture,
  newFormatDeclared,
} from "@executor-js/apps-host/portable";
import type { HostEgress } from "@executor-js/utils/url-policy";
import {
  createExecutor,
  toEffectRuntime,
  makeExecutorStorage,
  WorkflowHost,
  RepositoryHost,
  makeDeclarationCache,
  declarationConfig,
  hostedExecutorOrigin,
  publishingDomain as defaultPublishingDomain,
  remoteRegistry,
  httpEventSender,
  type DurableDeclarations,
  type Executor,
  type ExecutorDatabase,
  type RepositoryBackend,
  appsHostHolds,
  refusingNewFormat,
} from "@executor-js/sdk/core";
import {
  HostedBackground,
  HostedExecutor,
  ScheduledAuthority,
  makeScheduledAuthority,
  OrganizationIcons,
  makeOrganizationIcons,
  OrganizationDefaults,
  organizationDefaults,
  noOrganizationRemovals,
  lazyHostedApiDocument,
  hostedApi,
  hostedApiRevision,
  authSettings,
  clientMetadataSetting,
  firstPartyOAuthClients,
  hostedOAuthClientName,
  withDeploySetupWake,
  withExecutorAnalytics,
  automationUsage,
  maintainUsageRecords,
  makeSqlUsageStore,
  UsageStore,
  pruneToolCallLog,
  organizationBlobTtl,
  PublishingDomain,
} from "@executor-js/hosted-server";
import {
  defaultBlobPolicy,
  fileHandleSweepLoop,
  makeFileHandleStore,
  maxLocalFileBytes,
  resourceReadBytesConfig,
  pendingBlobSeconds,
  type StreamingSha256,
  type UserContentOptions,
} from "@executor-js/sdk/blobs";
import { hostedResourceLifecycle } from "@executor-js/hosted-server/resource-lifecycle";
import { hostedEventAuthority } from "@executor-js/hosted-server/events";
import { AutomationToolObservation, deliverEvents } from "@executor-js/sdk/scheduling";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { Digest, SecureRandom } from "effect/crypto";
import { HostedAppRuntime } from "@executor-js/hosted-server/app-ui/contracts";
import { workerdHostHandler } from "@executor-js/sdk/workerd";
import type { AppRuntime, BlobStorage, WorkflowRuntime } from "@executor-js/sdk/core";
import { Cause, Config, Effect, Layer, Option, Deferred, Schedule, Context, Scope } from "effect";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { SqlClient } from "effect/sql";

export interface SelfHostPlatform {
  readonly blobs: BlobStorage;

  readonly userContent: BlobStorage;

  readonly userContentRequiresSize: boolean;

  readonly hasher: () => StreamingSha256;
  readonly repositories: RepositoryBackend;
  readonly runtime: AppRuntime;
  readonly workflows: WorkflowRuntime;
  readonly declarations: DurableDeclarations;
}

export class SelfHostWorkflowRequests extends Context.Service<
  SelfHostWorkflowRequests,
  Effect.Success<ReturnType<typeof workerdHostHandler>>
>()("self-host/WorkflowRequests") {}

type ExecutorHooks = NonNullable<Parameters<typeof createExecutor>[0]["hooks"]>;

export interface ExecutorExtension<E2, R2> {
  readonly newFormatAccounts?: ExecutorHooks["newFormatAccounts"];
  readonly memberDeparted?: (executor: Executor) => MemberDeparted;
  readonly extend: (executor: Executor) => Effect.Effect<Executor, E2, R2>;
}

export type ExtendExecutor<E1, R1, E2, R2> = (
  storage: ExecutorDatabase,
  repositories: RepositoryBackend,
) => Effect.Effect<ExecutorExtension<E2, R2>, E1, R1 | SecureRandom.SecureRandom | Digest.Digest>;

export const selfHostExecutorServices = <E, R, E1 = never, R1 = never, E2 = never, R2 = never>(
  egress: HostEgress,
  acquire: (executor: Effect.Effect<Executor>) => Effect.Effect<SelfHostPlatform, E, R>,
  extend?: ExtendExecutor<E1, R1, E2, R2>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const key = yield* Config.Redacted("EXECUTOR_ENCRYPTION_KEY");
      const settings = yield* authSettings;
      const origin = settings.url;
      const accountCallback = settings.oauthRedirectUri;
      const clientMetadata = yield* clientMetadataSetting({
        origin,
        oauthRedirectUri: Option.getOrUndefined(accountCallback),
      });
      const firstPartyClients = yield* firstPartyOAuthClients({
        registrations: "operator",
      });
      const storage = yield* makeExecutorStorage({ provider: "postgresql" });
      const evaluation = yield* declarationConfig;
      const server = yield* Scope.Scope;
      const background = (work: Effect.Effect<void>) =>
        Effect.forkIn(work, server).pipe(Effect.as(true));
      const ready = yield* Deferred.make<Executor>();

      const usage = makeSqlUsageStore(Effect.succeed(yield* SqlClient.SqlClient));
      const automationObservation = automationUsage(usage);
      const {
        runtime,
        workflows,
        declarations,
        blobs,
        userContent,
        userContentRequiresSize,
        hasher,
        repositories,
      } = yield* acquire(Deferred.await(ready)).pipe(
        Effect.provideService(AutomationToolObservation, automationObservation),
      );

      const domain = yield* publishingDomain;
      if (domain === defaultPublishingDomain)
        yield* Effect.logWarning(
          `Packages are published under ${defaultPublishingDomain}, which Executor Cloud also uses: a name here can match an app published there. Set EXECUTOR_PUBLISHING_DOMAIN to a domain you control.`,
        );
      const upstream = remoteRegistry(
        yield* Config.String("EXECUTOR_REGISTRY_URL").pipe(
          Config.withDefault(hostedExecutorOrigin),
        ),
      );
      const lifecycle = yield* hostedResourceLifecycle;
      const api = lazyHostedApiDocument(() =>
        executorSelfHostApiDocument(origin, extend !== undefined),
      );
      const revision = yield* hostedApiRevision(yield* api.body).pipe(
        Effect.provide(Digest.layerWebCrypto),
      );
      const extension =
        extend === undefined
          ? undefined
          : yield* extend(storage, repositories).pipe(
              Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
            );
      const productSql = yield* SqlClient.SqlClient;
      const database = productSql;

      const pendingSeconds = yield* Config.Number("EXECUTOR_FILE_HANDLE_PENDING_SECONDS").pipe(
        Config.withDefault(pendingBlobSeconds),
      );

      const maxResourceReadBytes = yield* resourceReadBytesConfig;
      const userContentOptions: UserContentOptions = {
        store: userContent,
        handles: makeFileHandleStore({ sql: database, table: "hosted_file_handles" }),
        hasher,
        policy: {
          ...defaultBlobPolicy,
          maxFileBytes: maxLocalFileBytes,
          maxResourceReadBytes,
          requiresSize: userContentRequiresSize,
          pendingSeconds,
          ttlSeconds: organizationBlobTtl(database),
        },
      };
      const executor = yield* createExecutor({
        database: storage,
        secret: key,
        origin,
        git: repositories,
        markdown: markdownRefusals,
        blobs,
        userContent: userContentOptions,
        runtime,
        workflows,
        registry: {
          storage: yield* Effect.flatMap(selfHostPublishers(domain), makeRegistryStorage),
          upstream,
        },
        hooks:
          extension?.newFormatAccounts === undefined
            ? lifecycle.hooks
            : { ...lifecycle.hooks, newFormatAccounts: extension.newFormatAccounts },
        oauth: {
          httpClient: egress.client,
          clientName: hostedOAuthClientName,
          urlPolicy: egress.policy,
          ...(Option.isSome(clientMetadata)
            ? {
                clientMetadataUrl: clientMetadata.value.url,
                clientMetadataRedirectUri: clientMetadata.value.redirectUri,
              }
            : {}),
          firstPartyClients,
        },
        cache: {
          memory: makeDeclarationCache(evaluation.limits),
          durable: declarations,
          toolListings: evaluation.toolListings,
        },
        hostApi: hostedApi([origin], revision),
        background,
        events: {
          sender: httpEventSender(egress),
          authorize: hostedEventAuthority(Effect.succeed(productSql)),
          allowInsecureCallbacks: egress.policy.allowLoopbackHttp,
          ...(extension === undefined
            ? {}
            : { newFormatDeclared: newFormatDeclared(yield* SqlClient.SqlClient) }),
        },
      }).pipe(
        Effect.flatMap(
          extension === undefined
            ? (built) => Effect.succeed(refusingNewFormat(built, appsHostHolds(productSql)))
            : extension.extend,
        ),
        Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
      );
      yield* lifecycle.attach(executor, { requireVerifiedEmail: false });
      yield* Deferred.succeed(ready, executor);
      yield* Effect.forkScoped(deliverEvents(executor));
      const auth = yield* extension?.memberDeparted === undefined
        ? selfHostAuth
        : selfHostAuth.pipe(
            Effect.provideService(
              SelfHostMemberDeparted,
              endLinksAfterDeparture(extension.memberDeparted(executor), background),
            ),
          );
      const appsHostContractRebuild = yield* startupAppsHostContractRebuild(
        appsHostPlane(executor),
      );
      yield* runStartupDataSteps(
        {
          executor,
          ...(appsHostContractRebuild === undefined ? {} : { appsHostContractRebuild }),
        },
        "private_hosted",
      );
      yield* Effect.forkScoped(
        expireIdleAgentGrants(auth.agentGrants).pipe(
          Effect.catch(() => Effect.logWarning("Idle agent grant expiry failed")),
          Effect.repeat(Schedule.spaced("1 day")),
        ),
      );

      const sweepSeconds = yield* Config.Number("EXECUTOR_FILE_HANDLE_SWEEP_SECONDS").pipe(
        Config.withDefault(600),
      );
      yield* Effect.forkScoped(
        fileHandleSweepLoop({
          handles: userContentOptions.handles,
          store: userContent,
          every: Schedule.spaced(`${sweepSeconds} seconds`),
        }),
      );

      yield* Effect.forkScoped(
        maintainUsageRecords(usage, database).pipe(
          Effect.catch(() => Effect.logWarning("Usage record retention could not run")),
          Effect.repeat(Schedule.spaced("1 hour")),
        ),
      );
      yield* Effect.forkScoped(
        executor[RepositoryHost].recover.pipe(
          Effect.catch(() => Effect.logWarning("App repository recovery failed")),
          Effect.repeat(Schedule.spaced("10 seconds")),
        ),
      );
      yield* Effect.forkScoped(
        executor[WorkflowHost].reconcile.pipe(
          Effect.catch(() => Effect.logWarning("Workflow queue reconciliation failed")),
          Effect.repeat(Schedule.spaced("5 seconds")),
        ),
      );
      yield* Effect.forkScoped(
        pruneToolCallLog.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Tool call log pruning failed", cause),
          ),
          Effect.repeat(Schedule.spaced("5 minutes")),
        ),
      );
      const initialize = yield* organizationDefaults(executor, origin, api.document, false);
      const scheduleAuthority = yield* makeScheduledAuthority(executor);
      const hosted = withDeploySetupWake(withExecutorAnalytics(executor));
      const groupDatabase = yield* SqlClient.SqlClient;
      const workflowRequests = yield* workerdHostHandler({
        executor: Effect.succeed(executor),
        blobs,
        userContent,
      }).pipe(Effect.provideService(AutomationToolObservation, automationObservation));
      return Layer.mergeAll(
        Layer.succeed(UsageStore, usage),
        Layer.succeed(AutomationToolObservation, automationObservation),
        Layer.succeed(SelfHostWorkflowRequests, workflowRequests),
        Layer.succeed(SelfHostAuth, auth),
        Layer.succeed(ScheduledAuthority, scheduleAuthority),
        Layer.succeed(GroupDatabase, Effect.succeed(groupDatabase)),
        Layer.succeed(OrganizationIcons, makeOrganizationIcons(blobs)),
        Layer.succeed(AppGitOrigins, () => [new URL(origin).origin]),
        Layer.succeed(
          AppManagementHost,
          Effect.succeed({
            executor: hosted,
            access: yield* hostedAppCapabilities,
          }),
        ),
        Layer.succeed(HostedExecutor, Effect.succeed(hosted)),
        Layer.succeed(HostedBackground, background),
        Layer.succeed(OrganizationDefaults, initialize),
        Layer.succeed(PublishingDomain, domain),
        Layer.succeed(HostedAppRuntime, toEffectRuntime(runtime, blobs)),
        noOrganizationRemovals,
      );
    }),
  );
