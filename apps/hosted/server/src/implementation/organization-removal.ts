import { deleteOrganizationRecords } from "./organization-records.ts";
import { organizationIconKey } from "./organization-icons.ts";
import { browserOnly, requireOrganizationOwner } from "./access.ts";
import { Cause, Duration, Effect, Schedule, Schema } from "effect";
import { policyDatabase } from "./resource-policy.ts";
import { OwnerServices, StorageError, defaultWebhookLifecycleLimits } from "@executor-js/sdk/core";
import {
  AuthenticationUnavailable,
  CurrentPrincipal,
  CurrentUserId,
  SessionAuthentication,
} from "../contracts/auth.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import {
  OrganizationIcons,
  organizationOwner,
  type OrganizationId,
} from "../contracts/organization.ts";
import {
  OrganizationAppData,
  OrganizationBilling,
  OrganizationEmails,
  HeldOrganizationNotFound,
  OrganizationHoldPeriod,
  OrganizationNotRestorable,
  OrganizationPackages,
  OrganizationRemovals,
  OrganizationRemovalFailed,
  type OrganizationAppDataTurn,
  type OrganizationHistoryPosition,
  restartableRemoval,
  type OrganizationRemovalRetries,
  type OrganizationRemovalStepRunner,
} from "../contracts/organization-removal.ts";

export { deleteOrganizationRecords };

const providerRetries: OrganizationRemovalRetries = {
  limit: 5,
  delay: "30 seconds",
  backoff: "exponential",
};
const storeRetries: OrganizationRemovalRetries = {
  limit: 5,
  delay: "5 seconds",
  backoff: "linear",
};

const startEmails = <R>(
  step: OrganizationRemovalStepRunner<R>,
  organization: OrganizationId,
  instance: string,
) =>
  Effect.gen(function* () {
    const emails = yield* OrganizationEmails;
    yield* step("start-emails", storeRetries, emails.start(organization, instance)).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("The emails about a deleted organization could not be started", {
              organization,
            }),
      ),
    );
  });

const passesWithoutProgress = 30;

// external: one app that can't be erased yet must not keep the others waiting, so each pass goes through all of them.
const untilNoneLeft = <R>(
  step: OrganizationRemovalStepRunner<R>,
  name: "remove-app-hosts" | "erase-app-data",
  organization: OrganizationId,
  turn: (
    organization: OrganizationId,
    after: string | null,
  ) => Effect.Effect<OrganizationAppDataTurn, unknown>,
) =>
  Effect.gen(function* () {
    let idle = 0;
    while (true) {
      let after: string | null = null;
      let left = 0;
      let worked = false;
      do {
        const done: OrganizationAppDataTurn = yield* step(
          name,
          storeRetries,
          turn(organization, after),
        );
        after = done.after;
        left += done.left;
        worked ||= done.worked;
      } while (after !== null);
      if (left === 0) return;
      idle = worked ? 0 : idle + 1;
      if (idle === passesWithoutProgress)
        return yield* new OrganizationRemovalFailed({ organization, step: name });
    }
  });

const LiveWebhooks = Schema.Tuple([Schema.Struct({ webhooks: Schema.Int })]);

export const previewOrganizationRemoval = Effect.gen(function* () {
  const current = yield* requireOrganizationOwner;
  const executor = yield* Effect.flatten(HostedExecutor);
  const apps = yield* executor.apps.list({ owner: current.owner });
  const accounts = yield* executor.accounts.list({ owner: current.owner });
  const sql = yield* policyDatabase;
  const [live] = yield* sql`select count(*)::int as webhooks from executor_webhooks
    where owner = ${current.owner} and status <> 'stopped'`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(LiveWebhooks)),
    Effect.mapError(() => new StorageError()),
  );
  const period = (yield* OrganizationHoldPeriod)(current.organization);
  return {
    organization: current.organization,
    apps: apps.length,
    accounts: accounts.length,
    webhooks: live.webhooks,
    ...(period === null ? {} : { restorableDays: Math.floor(Duration.toDays(period)) }),
  };
});

export const beginOrganizationRemoval = Effect.gen(function* () {
  yield* browserOnly;
  const started = yield* previewOrganizationRemoval;
  const executor = yield* Effect.flatten(HostedExecutor);
  const removals = yield* OrganizationRemovals;
  const organization = started.organization;
  const owner = organizationOwner(organization);
  yield* executor.owners.check({ owner });
  const period = (yield* OrganizationHoldPeriod)(organization);
  const removal =
    period === null
      ? yield* removals.begin(organization, restartableRemoval(organization))
      : yield* removals.hold(organization, { by: yield* CurrentUserId, period });
  return { started, removal };
});

export const holdOrganization = Effect.gen(function* () {
  const { organization } = yield* requireOrganizationOwner;
  if ((yield* OrganizationHoldPeriod)(organization) === null)
    return yield* new OrganizationNotRestorable();
  return yield* beginOrganizationRemoval;
});

export const heldOrganizations = Effect.gen(function* () {
  const removals = yield* OrganizationRemovals;
  return { organizations: yield* removals.heldFor((yield* CurrentPrincipal).userId) };
});

export const restoreOrganization = (organization: OrganizationId, deletion: string) =>
  Effect.gen(function* () {
    const removals = yield* OrganizationRemovals;
    const owner = (yield* CurrentPrincipal).userId;
    if (!(yield* removals.restore(organization, { owner, deletion })))
      return yield* new HeldOrganizationNotFound();
    return { organization };
  });

export const eraseHeldOrganization = (organization: OrganizationId, deletion: string) =>
  Effect.gen(function* () {
    const removals = yield* OrganizationRemovals;
    const owner = (yield* CurrentPrincipal).userId;
    const removal = yield* removals.erase(organization, { owner, deletion });
    return removal ?? (yield* new HeldOrganizationNotFound());
  });

export const removeOrganizationDurably = <R = never>(
  organization: OrganizationId,
  step: OrganizationRemovalStepRunner<R>,
) =>
  Effect.gen(function* () {
    const executor = yield* Effect.flatten(HostedExecutor);
    const authentication = yield* SessionAuthentication;
    const icons = yield* OrganizationIcons;
    const removals = yield* OrganizationRemovals;
    const billing = yield* OrganizationBilling;
    const packages = yield* OrganizationPackages;
    const appData = yield* OrganizationAppData;
    const owner = organizationOwner(organization);
    yield* step(
      "cancel-billing",
      providerRetries,
      Effect.gen(function* () {
        const record = yield* removals.read(organization);
        if (record === null || record.status === "held")
          return yield* new OrganizationRemovalFailed({ organization, step: "cancel-billing" });
        yield* billing.cancel(organization);
      }),
    );
    yield* startEmails(step, organization, restartableRemoval(organization));
    const erase: OrganizationRemovalStepRunner<R> = (name, retries, work) =>
      step(
        name,
        retries,
        appData === null ? work : Effect.andThen(appData.unlessPaused(organization), work),
      );
    const erasing =
      appData !== null &&
      (yield* step("remember-apps", storeRetries, appData.remember(organization)))
        ? appData
        : null;
    yield* erase(
      "unregister-webhooks",
      providerRetries,
      Effect.gen(function* () {
        if ((yield* OwnerServices) === "send-nothing")
          return yield* Effect.logInfo("The organization's removal sends nothing to its services", {
            organization,
          });
        let left = 0;
        const apps = yield* executor.apps.list({ owner });
        for (const app of apps) {
          const subscriptions = yield* executor.webhooks.list({ app: app.id });
          for (const subscription of subscriptions)
            if (subscription.status !== "stopped")
              yield* executor.webhooks.remove({ app: app.id, subscription: subscription.id }).pipe(
                Effect.retry({
                  while: (error) => error._tag === "WebhookConflict",
                  schedule: Schedule.spaced("500 millis"),
                  times: Math.ceil(defaultWebhookLifecycleLimits.leaseMs / 500),
                }),
                Effect.flatMap((removed) =>
                  Effect.gen(function* () {
                    if (removed.status === "stopped") return;
                    if (removed.status !== "disabled")
                      return yield* new OrganizationRemovalFailed({
                        organization,
                        step: "unregister-webhooks",
                      });
                    left += 1;
                    yield* executor.webhooks.confirmRemoval({
                      app: app.id,
                      subscription: subscription.id,
                    });
                  }),
                ),
                Effect.catchTags({
                  WebhookNotFound: () => Effect.void,
                  AppNotFound: () => Effect.void,
                  WebhookFailed: (error) =>
                    error.reason === "inactive" ? Effect.void : Effect.fail(error),
                }),
              );
        }
        if (left > 0)
          yield* Effect.logInfo(
            "The organization's removal left webhooks that only a person can remove; they may still exist at the outside service",
            { organization, webhooks: left },
          );
      }),
    );
    const clearHistory = (position?: OrganizationHistoryPosition) =>
      erase("clear-history", storeRetries, removals.clearHistory(organization, position));
    let stoppedAt = yield* clearHistory();
    while (stoppedAt !== null) stoppedAt = yield* clearHistory(stoppedAt);
    if (erasing !== null)
      yield* untilNoneLeft(erase, "remove-app-hosts", organization, erasing.removeHosts);
    yield* erase("purge-owner-store", storeRetries, executor.owners.remove({ owner }));
    yield* erase(
      "delete-auth-records",
      storeRetries,
      authentication
        .removeOrganization(
          organization,
          Effect.mapError(
            removals.deleteRecord(organization),
            () => new AuthenticationUnavailable(),
          ),
        )
        .pipe(
          Effect.flatMap((deleted) => removals.recordLogo(organization, deleted.logo)),
          Effect.catchTag("OrganizationForbidden", () => Effect.void),
        ),
    );
    yield* erase("resweep-owner-store", storeRetries, executor.owners.remove({ owner }));
    yield* erase(
      "release-icon",
      storeRetries,
      Effect.gen(function* () {
        const current = yield* removals.read(organization);
        const key = current === null ? undefined : organizationIconKey(organization, current.logo);
        if (key !== undefined) yield* icons.remove(organization, key);
      }),
    );
    yield* erase("purge-packages", storeRetries, packages.remove(owner));
    if (erasing !== null)
      yield* untilNoneLeft(erase, "erase-app-data", organization, erasing.erase);
    yield* erase("finish", storeRetries, removals.finish(organization));
  });

export const holdOrganizationDurably = <R, W>(
  organization: OrganizationId,
  instance: string,
  options: {
    readonly wait: Effect.Effect<void, never, W>;
    readonly step: OrganizationRemovalStepRunner<R>;
    readonly cancelAgain: (options: {
      readonly onlyIf: Effect.Effect<boolean, unknown>;
    }) => Effect.Effect<unknown, unknown>;
  },
) =>
  Effect.gen(function* () {
    const removals = yield* OrganizationRemovals;
    const billing = yield* OrganizationBilling;
    // external: a restored owner may buy a plan again, so billing asks once it has listed the plans to end.
    const whileRemoved = {
      onlyIf: Effect.map(removals.read(organization), (record) => record?.instance === instance),
    };
    yield* options.step(
      "cancel-billing",
      providerRetries,
      billing.cancel(organization, whileRemoved),
    );
    yield* startEmails(options.step, organization, instance);
    yield* options.wait;
    yield* options.step("cancel-billing-again", providerRetries, options.cancelAgain(whileRemoved));
  });

// external: billing is cancelled again once every earlier checkout has ended.
export const cancelBillingAgain = <A, R, W>(
  organization: OrganizationId,
  options: {
    readonly wait: Effect.Effect<void, never, W>;
    readonly step: OrganizationRemovalStepRunner<R>;
    readonly cancel: Effect.Effect<A, unknown>;
  },
) =>
  Effect.gen(function* () {
    const removals = yield* OrganizationRemovals;
    yield* options.wait;
    yield* options.step(
      "cancel-billing-again",
      providerRetries,
      Effect.gen(function* () {
        if ((yield* removals.read(organization)) !== null) yield* options.cancel;
      }),
    );
  });
