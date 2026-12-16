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
const authorized = (
  auth: typeof SessionAuthentication.Service,
  input: { organization: OrganizationReference; app: AppId; subscription: WebhookId },
  ownerOnly: "always" | "setup" | "never",
) =>
  Effect.gen(function* () {
    const resolved = yield* auth.organization(input.organization);
    const principal = yield* CurrentPrincipal;
    const membership = yield* auth.membership(principal, resolved.id);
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
      if (
        subscription.actor !== null &&
        (ownerOnly === "always" ||
          (ownerOnly === "setup" && subscription.status === "setup-required"))
      )
        yield* requireAccountOwner(subscription.sourceAccount);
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
      return handlers
        .handle("read", ({ params }) =>
          Effect.flatMap(authorized(auth, params, "setup"), (executor) =>
            executor.webhookSetup.read(params),
          ),
        )
        .handle("complete", ({ params, payload }) =>
          Effect.flatMap(authorized(auth, params, "always"), (executor) =>
            executor.webhookSetup.complete({ ...params, ...payload }),
          ).pipe(Effect.tap(() => Effect.flatten(ScheduleWakeup))),
        )
        .handle("remove", ({ params }) =>
          Effect.flatMap(authorized(auth, params, "never"), (executor) =>
            executor.webhooks.remove(params),
          ),
        )
        .handle("confirmRemoval", ({ params }) =>
          Effect.flatMap(authorized(auth, params, "never"), (executor) =>
            executor.webhooks.confirmRemoval(params),
          ).pipe(Effect.tap(() => Effect.flatten(ScheduleWakeup))),
        );
    }),
);
