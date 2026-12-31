import { appsPlatformRole, namedEventOwners } from "./organization-route.ts";
import { newFormatDeclared } from "@executor-js/apps-host/portable";
import { urlPolicyConfig, type HostEgress } from "@executor-js/utils/url-policy";
import { Digest, SecureRandom } from "effect/crypto";
import {
  firstPartyOAuthClients,
  hostedApi,
  hostedApiRevision,
  hostedOAuthClientName,
} from "@executor-js/hosted-server";
import { servesBuiltApiDocument } from "../contracts/browser.ts";
import api from "../../.generated/executor-api-revision-apps.json" with { type: "json" };
import publishedApi from "../../.generated/executor-api-revision.json" with { type: "json" };
import { hostedResourceLifecycle } from "@executor-js/hosted-server/resource-lifecycle";
import {
  createExecutor,
  declarationConfig,
  httpEventSender,
  remoteRegistry,
  StorageError,
  makeExecutorStorage,
  type MarkdownReader,
  type RegistryOptions,
} from "@executor-js/sdk/core";
import { hostedEventAuthority } from "@executor-js/hosted-server/events";
import { SqlClient } from "effect/sql";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import * as Cloudflare from "alchemy/Cloudflare";
import { Context, Effect, FiberSet, Option, type Redacted } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { cachedVersionSources } from "../implementation/version-source-cache.ts";
import type { AppSources } from "./source.ts";
import { isolateDeclarations } from "./isolate-memory.ts";
import { CloudExecutorAccounts } from "./cloud-executor-accounts.ts";
import { ListingRoomSetting } from "./listing-room.ts";
import { isolateCredentials } from "./isolate-credentials.ts";
import { cloudBlobs } from "./blobs.ts";
import { cloudWorkflows } from "./workflow-runtime.ts";
import { cloudRuntime } from "./runtime.ts";
import { durableDeclarations } from "./durable-declarations.ts";
import { makeBatchExecutionMemo } from "./batch-execution.ts";
import { InvocationDatabase } from "./invocation-database.ts";
import { backgroundWait, CurrentRequest, ownTelemetryScope } from "./served-request.ts";
import { TelemetryDrainScope, TelemetryWaitReport } from "@executor-js/telemetry";
import { cloudEncryptionKey } from "./secrets.ts";
import { cloudOrigin, cloudResourceOrigins, productionStage, stageName } from "./stage.ts";
import { missingFirstPartyGitHubClient } from "./first-party-oauth-settings.ts";
import { cloudAccountSignIns } from "../implementation/oauth-proxy-settings.ts";
import { cloudClientMetadata } from "./client-metadata.ts";
import { oauthRenewals } from "./oauth-renewals.ts";
import type { AppDataSupervisor } from "./app-data.ts";

export const cloudEgress = Effect.gen(function* () {
  const policy = yield* urlPolicyConfig;
  const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
  return { policy, client } satisfies HostEgress;
});

const cloudFirstPartyOAuthClients = Effect.gen(function* () {
  const clients = yield* firstPartyOAuthClients({
    registrations: "executor",
  });
  const production = Option.getOrUndefined(yield* stageName) === productionStage;
  if (production && !clients.some((client) => client.id === "github"))
    return yield* Effect.die(new Error(missingFirstPartyGitHubClient));
  return clients;
});

export type CloudRegistryFactory = (input: {
  readonly services: Context.Context<SqlClient.SqlClient>;
  readonly git: ReturnType<AppSources>;
  readonly origin: string;
  readonly secret: Redacted.Redacted<string>;
  readonly egress: HostEgress;
}) => Effect.Effect<RegistryOptions, unknown>;

export const cloudExecutor = Effect.fn(function* (
  databases: Cloudflare.DurableObject<AppDataSupervisor>,
  appSources: AppSources,
  markdown: MarkdownReader,
  registryFactory?: CloudRegistryFactory,
) {
  const encryptionKey = yield* cloudEncryptionKey.pipe(Effect.orDie);
  const newFormatAccountsFor = yield* CloudExecutorAccounts;
  const origin = yield* cloudOrigin.pipe(Effect.orDie);
  const resourceOrigins = yield* cloudResourceOrigins.pipe(Effect.orDie);
  const webhookOrigin = resourceOrigins.api[0];
  const apiOrigin = resourceOrigins.api[0];
  const apiRevision =
    apiOrigin === undefined || servesBuiltApiDocument(apiOrigin)
      ? (yield* appsPlatformRole) === "twin"
        ? publishedApi.revision
        : api.revision
      : yield* Effect.promise(() => import("../implementation/default-app.ts")).pipe(
          Effect.flatMap(({ executorCloudApiDocument }) =>
            hostedApiRevision(JSON.stringify(executorCloudApiDocument(apiOrigin))),
          ),
          Effect.provide(Digest.layerWebCrypto),
        );
  const accountSignIns = yield* cloudAccountSignIns.pipe(Effect.orDie);
  const egress = yield* cloudEgress;
  const renewals = yield* oauthRenewals;
  const clientMetadata = yield* cloudClientMetadata.pipe(Effect.orDie);
  const firstPartyClients = yield* cloudFirstPartyOAuthClients.pipe(Effect.orDie);
  const { toolListings } = yield* declarationConfig.pipe(Effect.orDie);
  const room = yield* ListingRoomSetting;
  const makeRuntime = yield* cloudRuntime(origin, databases);
  const workflows = yield* cloudWorkflows;
  const blobs = yield* cloudBlobs;
  const database = (yield* InvocationDatabase).pipe(Effect.mapError(() => new StorageError()));
  const backgroundWork = yield* makeExecutionMemo(
    Effect.gen(function* () {
      yield* database;
      const scope = yield* Effect.scope;
      const fibers = yield* FiberSet.make();
      const drained = FiberSet.awaitEmpty(fibers);
      const records = yield* FiberSet.make();
      const recorded = FiberSet.awaitEmpty(records);
      const untilAnswered = Effect.flatMap(
        CurrentRequest,
        (request) => request?.untilAnswered() ?? Effect.void,
      );
      const served = yield* CurrentRequest;
      let drainEnded = false;
      yield* Effect.addFinalizer(() =>
        (served?.scope === scope
          ? served.bounded(drained, "background")
          : Effect.asVoid(Effect.timeoutOption(drained, backgroundWait))
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              drainEnded = true;
            }),
          ),
        ),
      );
      const join = Effect.flatMap(CurrentRequest, (request) =>
        request === undefined || request.scope === scope ? Effect.void : request.join(drained),
      );
      return (work: Effect.Effect<void>, when: "now" | "before the answer" | "after the answer") =>
        Effect.suspend(() =>
          drainEnded
            ? Effect.currentSpan.pipe(
                Effect.option,
                Effect.flatMap((span) =>
                  Effect.logWarning(
                    "Background work was refused: this execution had already finished draining",
                    {
                      forkedFrom: Option.match(span, {
                        onNone: () => "no span",
                        onSome: (current) => current.name,
                      }),
                      trace: Option.match(span, {
                        onNone: () => "none",
                        onSome: (current) => current.traceId,
                      }),
                    },
                  ),
                ),
                Effect.as(false),
              )
            : FiberSet.run(
                fibers,
                when === "after the answer" ? Effect.andThen(untilAnswered, work) : work,
              ).pipe(
                Effect.tap((fiber) =>
                  when === "before the answer"
                    ? Effect.andThen(
                        FiberSet.add(records, fiber),
                        Effect.flatMap(
                          CurrentRequest,
                          (request) => request?.answerAfter(recorded) ?? Effect.void,
                        ),
                      )
                    : Effect.void,
                ),
                Effect.andThen(join),
                Effect.as(true),
              ),
        );
    }),
  );
  const inBackground =
    (when: "now" | "before the answer" | "after the answer") => (work: Effect.Effect<void>) =>
      backgroundWork.pipe(
        Effect.flatMap((run) => run(work, when)),
        Effect.catchTag("StorageError", () => Effect.succeed(false)),
      );
  const background = inBackground("now");
  const beforeAnswer = inBackground("before the answer");
  const afterAnswer = inBackground("after the answer");
  const eventOwners = yield* namedEventOwners;
  const executor = yield* makeBatchExecutionMemo(
    Effect.gen(function* () {
      const key = yield* encryptionKey;
      const services = yield* database;
      const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
        Effect.provideContext(services),
      );
      const lifecycle = yield* hostedResourceLifecycle.pipe(Effect.provideContext(services));
      const execution = yield* Effect.context<never>();
      const detached = (work: Effect.Effect<void>) => {
        Effect.runForkWith(execution)(background(work));
      };
      const git = appSources(background);
      const registry =
        registryFactory === undefined
          ? remoteRegistry(apiOrigin ?? origin)
          : yield* registryFactory({
              services,
              git,
              origin: apiOrigin ?? origin,
              secret: key,
              egress,
            });
      const executor = yield* createExecutor({
        database: storage,
        credentials: yield* isolateCredentials(key),
        origin,
        webhookOrigin,
        git,
        markdown,
        blobs: yield* cachedVersionSources(origin, blobs),
        runtime: yield* Effect.flatMap(ownTelemetryScope, (own) =>
          makeRuntime.pipe(
            Effect.provideService(TelemetryDrainScope, own),
            own === undefined
              ? Effect.provideService(TelemetryWaitReport, () => Effect.void)
              : (runtime) => runtime,
          ),
        ),
        workflows,
        registry,
        hooks:
          newFormatAccountsFor === undefined
            ? lifecycle.hooks
            : {
                ...lifecycle.hooks,
                newFormatAccounts: yield* newFormatAccountsFor(
                  Context.get(services, SqlClient.SqlClient),
                  detached,
                ),
              },
        hostApi: hostedApi(resourceOrigins.api, apiRevision),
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
          ...(Option.isSome(accountSignIns.callbacks)
            ? { previousRedirectUris: accountSignIns.callbacks.value.previous }
            : {}),
          statePrefix: accountSignIns.statePrefix,
          firstPartyClients,
          renewals,
        },
        cache: {
          memory: isolateDeclarations,
          durable: durableDeclarations(databases),
          toolListings: room === undefined ? toolListings : { ...toolListings, room },
        },
        background,
        events: {
          sender: httpEventSender(egress),
          authorize: hostedEventAuthority(
            Effect.succeed(Context.get(services, SqlClient.SqlClient)),
          ),
          allowInsecureCallbacks: egress.policy.allowLoopbackHttp,
          ...(eventOwners === undefined ? {} : { owners: eventOwners }),
          newFormatDeclared: newFormatDeclared(Context.get(services, SqlClient.SqlClient)),
        },
      }).pipe(Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]));
      yield* lifecycle.attach(executor);
      return executor;
    }).pipe(
      Effect.mapError(() => new StorageError()),
      Effect.withSpan("runtime.cloud.executor.initialize"),
    ),
  );
  return { executor, database, beforeAnswer, afterAnswer };
});
