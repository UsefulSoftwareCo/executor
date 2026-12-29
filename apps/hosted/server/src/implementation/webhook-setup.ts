import { actorManagerOwner } from "./access.ts";
import { requireAccountOwner } from "./resource-policy.ts";
import type { WebhookId } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { AppId } from "@executor-js/sdk/core";
import { HostedApi } from "../contracts/api.ts";
import { SessionAuthentication, CurrentPrincipal, CurrentUserId } from "../contracts/auth.ts";
import {
  CurrentOrganization,
  organizationOwner,
  type OrganizationReference,
} from "../contracts/organization.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { OrganizationTombstones } from "../contracts/organization-removal.ts";
import { presentMembership } from "./organization.ts";
const authorized = (
  auth: typeof SessionAuthentication.Service,
  input: { organization: OrganizationReference; app: AppId; subscription: WebhookId },
) =>
  Effect.gen(function* () {
    const resolved = yield* auth.organization(input.organization);
    const principal = yield* CurrentPrincipal;
    const membership = yield* presentMembership(auth, principal, resolved.id);
    const access = {
      organization: resolved.id,
      role: membership.role,
      owner: organizationOwner(resolved.id),
      memberId: membership.memberId,
      slug: resolved.slug,
    };
    const executor = yield* Effect.flatten(HostedExecutor);
    yield* executor.apps.get({ owner: organizationOwner(resolved.id), app: input.app });
    yield* Effect.gen(function* () {
      const subscription = yield* executor.webhooks.get(input);
      yield* actorManagerOwner(input.app, subscription.actor);
      if (subscription.actor !== null) yield* requireAccountOwner(subscription.sourceAccount);
    }).pipe(
      Effect.provideService(CurrentOrganization, access),
      Effect.provideService(CurrentUserId, principal.userId),
    );
    return executor;
  });
export const hostedWebhookSetupHandlers = HttpApiBuilder.group(
  HostedApi,
  "webhookSetup",
  (handlers) =>
    Effect.gen(function* () {
      const auth = yield* SessionAuthentication;
      const tombstones = yield* OrganizationTombstones;
      const authorize = (params: Parameters<typeof authorized>[1]) =>
        authorized(auth, params).pipe(Effect.provideService(OrganizationTombstones, tombstones));
      return handlers
        .handle("read", ({ params }) =>
          Effect.flatMap(authorize(params), (executor) => executor.webhookSetup.read(params)),
        )
        .handle("complete", ({ params, payload }) =>
          Effect.flatMap(authorize(params), (executor) =>
            executor.webhookSetup.complete({ ...params, ...payload }),
          ).pipe(Effect.tap(() => Effect.flatten(ScheduleWakeup))),
        )
        .handle("remove", ({ params }) =>
          Effect.flatMap(authorize(params), (executor) => executor.webhooks.remove(params)),
        )
        .handle("confirmRemoval", ({ params }) =>
          Effect.flatMap(authorize(params), (executor) => executor.webhooks.confirmRemoval(params)),
        );
    }),
);
