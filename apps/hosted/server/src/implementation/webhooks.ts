import { OrganizationForbidden, organizationOwner } from "../contracts/organization.ts";
import { SessionAuthentication, BearerAuthentication, CurrentUserId } from "../contracts/auth.ts";
import { HttpServerResponse } from "effect/http";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { permitsAction, permitsApp } from "@executor-js/authorization";
import {
  AccountWebhooksActive,
  WebhookNotFound,
  eventRelayCallback,
  webhookCallback,
  type Executor,
  type AccountId,
  type AppId,
  type OwnerId,
  type StorageError,
  type WebhookSource,
  type WebhookSubscription,
} from "@executor-js/sdk/core";
import { HostedApi } from "../contracts/api.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { CurrentPolicy } from "../contracts/authorization.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import {
  actorManagerOwner,
  appReaderOwner,
  checkAccounts,
  currentOrganizationSlug,
  currentOwner,
  selectedApp,
  usableApp,
} from "./access.ts";
import { currentResourceAuthority, ownedAccountIds, requireAppAccess } from "./resource-policy.ts";

export const hostedWebhookCallback = Effect.flatMap(
  Effect.flatten(HostedExecutor),
  webhookCallback,
).pipe(
  Effect.catchTag("StorageError", () => Effect.succeed(HttpServerResponse.empty({ status: 503 }))),
);

export const hostedEventRelayCallback = Effect.flatMap(
  Effect.flatten(HostedExecutor),
  eventRelayCallback,
).pipe(
  Effect.catchTag("StorageError", () => Effect.succeed(HttpServerResponse.empty({ status: 503 }))),
);
const checkSubscriptionAccounts = (
  owner: OwnerId,
  subscription: WebhookSubscription,
  ownOnly = false,
) =>
  subscription.actor === null
    ? Effect.void
    : ownOnly
      ? checkAccounts(owner, { source: subscription.sourceAccount })
      : requireAppAccess(subscription.app, "manage").pipe(
          Effect.catchTag("OrganizationForbidden", () =>
            checkAccounts(owner, { source: subscription.sourceAccount }),
          ),
        );
interface AccountChecks {
  readonly manages: boolean;
  readonly sameOwner: boolean;
  readonly owned: ReadonlySet<AccountId>;
}
const accountChecks = (
  owner: OwnerId,
  app: AppId,
  input: { readonly manage: boolean; readonly accounts: readonly AccountId[] },
) =>
  Effect.gen(function* () {
    if (input.accounts.length === 0 && !input.manage)
      return {
        manages: false,
        sameOwner: true,
        owned: new Set<AccountId>(),
      } satisfies AccountChecks;
    const actor = yield* currentResourceAuthority;
    const manages = !input.manage
      ? false
      : yield* requireAppAccess(app, "manage").pipe(
          Effect.as(true),
          Effect.catchTag("OrganizationForbidden", () => Effect.succeed(false)),
        );
    const owned = yield* ownedAccountIds([...new Set(input.accounts)], actor);
    return {
      manages,
      sameOwner: owner === organizationOwner(actor.organization),
      owned,
    } satisfies AccountChecks;
  });
const accountVisible = (checks: AccountChecks, account: AccountId) =>
  checks.sameOwner && checks.owned.has(account);
const actorVisible = (
  checks: AccountChecks,
  caller: string | undefined,
  actor: string | null,
  account: AccountId,
) =>
  ((actor !== null && actor === caller) || checks.manages) &&
  (actor === null || accountVisible(checks, account));
const subscriptionVisible = (
  checks: AccountChecks,
  caller: string | undefined,
  actor: string | null,
  account: AccountId,
) =>
  checks.sameOwner &&
  (checks.manages || (actor !== null && actor === caller && checks.owned.has(account)));
const listedSubscriptions = (
  owner: OwnerId,
  app: AppId,
  subscriptions: readonly WebhookSubscription[],
) =>
  Effect.gen(function* () {
    const caller = yield* CurrentUserId;
    const checks = yield* accountChecks(owner, app, {
      manage: subscriptions.length > 0,
      accounts: subscriptions.flatMap((subscription) =>
        subscription.actor === null ? [] : [subscription.sourceAccount],
      ),
    });
    return subscriptions.filter((subscription) =>
      subscriptionVisible(checks, caller, subscription.actor, subscription.sourceAccount),
    );
  });
const visibleSources = <S extends WebhookSource>(
  owner: OwnerId,
  app: AppId,
  sources: readonly S[],
) =>
  Effect.gen(function* () {
    const caller = yield* CurrentUserId;
    const checks = yield* accountChecks(owner, app, {
      manage: sources.some((source) => source.actor === null || source.actor !== caller),
      accounts: sources.flatMap((source) => (source.actor === null ? [] : [source.account])),
    });
    return sources.filter(
      (source) =>
        source.status !== "removing" && actorVisible(checks, caller, source.actor, source.account),
    );
  });
const failedToRead = <E extends { readonly _tag: string }>(
  error: E,
): error is Exclude<E, StorageError> => error._tag !== "StorageError";
const listedIn = (executor: Executor, owner: OwnerId, app: AppId) =>
  Effect.gen(function* () {
    const policy = yield* CurrentPolicy;
    if (!permitsAction(policy, "read") || !permitsApp(policy, app)) return [];
    yield* appReaderOwner(app);
    yield* executor.apps.get({ owner, app });
    const subscriptions = yield* executor.webhooks.list({ app });
    return yield* listedSubscriptions(owner, app, subscriptions);
  }).pipe(Effect.catchIf(failedToRead, () => Effect.succeed([])));
export const visibleAccountRefusal = (executor: Executor, refusal: AccountWebhooksActive) =>
  Effect.gen(function* () {
    if (refusal.dependents === undefined) return refusal;
    const owner = yield* currentOwner;
    const holders = refusal.dependents.visible;
    const apps = [...new Set(holders.map((holder) => holder.app))];
    const shown = new Set(
      (yield* Effect.forEach(
        apps,
        (app) =>
          Effect.map(listedIn(executor, owner, app), (subscriptions) =>
            subscriptions.map((subscription) => `${app}/${subscription.id}`),
          ),
        { concurrency: 4 },
      )).flat(),
    );
    const visible = holders.filter((holder) => shown.has(`${holder.app}/${holder.subscription}`));
    return new AccountWebhooksActive({
      account: refusal.account,
      dependents: { visible, hidden: refusal.dependents.hidden + holders.length - visible.length },
    });
  });
const managedSubscription = (
  executor: Executor,
  params: Parameters<Executor["webhooks"]["get"]>[0],
  ownOnly = false,
) =>
  Effect.gen(function* () {
    const subscription = yield* executor.webhooks.get(params);
    const owner = yield* actorManagerOwner(params.app, subscription.actor);
    yield* executor.apps.get({ owner, app: params.app });
    yield* checkSubscriptionAccounts(owner, subscription, ownOnly);
    return subscription;
  });
const visibleSource = (owner: OwnerId, app: AppId, source: WebhookSource) =>
  Effect.gen(function* () {
    yield* actorManagerOwner(app, source.actor);
    if (source.actor !== null) yield* checkAccounts(owner, { source: source.account });
  });
const managedSource = (executor: Executor, input: { app: AppId; account: AccountId }) =>
  Effect.gen(function* () {
    const owner = yield* currentOwner;
    yield* executor.apps.get({ owner, app: input.app });
    const source = (yield* executor.webhooks.sources({ app: input.app })).find(
      (item) => item.account === input.account,
    );
    if (source === undefined || source.status === "removing") return yield* new WebhookNotFound();
    yield* visibleSource(owner, input.app, source);
    return source;
  });
export const hostedWebhookHandlers = HttpApiBuilder.group(HostedApi, "webhooks", (handlers) =>
  Effect.gen(function* () {
    const auth = yield* SessionAuthentication;
    const api = yield* BearerAuthentication;
    return handlers
      .handle("get", ({ params }) =>
        Effect.gen(function* () {
          yield* appReaderOwner(params.app);
          return yield* managedSubscription(yield* Effect.flatten(HostedExecutor), params);
        }),
      )
      .handle("confirmRemoval", ({ params }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          const saved = yield* executor.webhooks.get(params);
          const owner = yield* actorManagerOwner(params.app, saved.actor);
          yield* executor.apps.get({ owner, app: params.app });
          const removed = yield* executor.webhooks.confirmRemoval(params);
          yield* Effect.flatten(ScheduleWakeup);
          return removed;
        }),
      )
      .handle("setupLink", ({ params }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          const subscription = yield* managedSubscription(executor, params);
          if (subscription.status === "setup-required")
            yield* checkSubscriptionAccounts(yield* currentOwner, subscription, true);
          yield* executor.webhookSetup.read(params);
          const slug = yield* currentOrganizationSlug(auth, api);
          return {
            url: `${auth.origin}/org/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(params.app)}/${encodeURIComponent(params.subscription)}`,
          };
        }),
      )
      .handle("definitions", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* appReaderOwner(params.app);
          const executor = yield* Effect.flatten(HostedExecutor);
          const { accounts } = yield* selectedApp(executor, owner, params.app);
          return yield* executor.webhooks.definitions({ ...params, accounts });
        }),
      )
      .handle("list", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* appReaderOwner(params.app);
          const executor = yield* Effect.flatten(HostedExecutor);
          yield* executor.apps.get({ owner, app: params.app });
          const subscriptions = yield* executor.webhooks.list(params);
          return yield* listedSubscriptions(owner, params.app, subscriptions);
        }),
      )
      .handle("create", ({ params, payload }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          const actor = yield* CurrentUserId;
          if (actor === undefined) return yield* new OrganizationForbidden();
          const owner = yield* currentOwner;
          yield* usableApp(executor, owner, params.app);
          yield* checkAccounts(owner, { source: payload.sourceAccount });
          return yield* executor.webhooks.create({ ...params, ...payload, actor });
        }),
      )
      .handle("reconcile", ({ params }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          yield* managedSubscription(executor, params);
          return yield* executor.webhooks.reconcile(params);
        }),
      )
      .handle("remove", ({ params }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          yield* managedSubscription(executor, params);
          return yield* executor.webhooks.remove(params);
        }),
      )
      .handle("sources", ({ params }) =>
        Effect.gen(function* () {
          const owner = yield* appReaderOwner(params.app);
          const executor = yield* Effect.flatten(HostedExecutor);
          yield* executor.apps.get({ owner, app: params.app });
          const sources = yield* executor.webhooks.sources(params);
          return yield* visibleSources(owner, params.app, sources);
        }),
      )
      .handle("configureSource", ({ params, payload }) =>
        Effect.gen(function* () {
          const executor = yield* Effect.flatten(HostedExecutor);
          const source = yield* managedSource(executor, params);
          const saved = yield* executor.webhooks.configureSource({
            app: params.app,
            account: params.account,
            expected: { id: source.id, actor: source.actor, revision: source.revision },
            ...payload,
          });
          yield* Effect.flatten(ScheduleWakeup);
          return saved;
        }),
      );
  }),
);
