import { Context, Duration, Effect, Schema } from "effect";
import { ApiError } from "@executor-js/utils/api-error";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";
import {
  StorageError,
  AppWorkflowsActive,
  AccountWorkflowsActive,
  type OwnerId,
} from "@executor-js/sdk/core";
import {
  AuthenticationUnavailable,
  BrowserSessionOnly,
  Forbidden,
  RequireBrowserSession,
} from "./auth.ts";
import {
  OrganizationForbidden,
  OrganizationId,
  OrganizationReference,
  RequireOrganization,
} from "./organization.ts";

export const OrganizationRemoved = Schema.Struct({
  organization: OrganizationId,
  apps: Schema.Int,
  accounts: Schema.Int,
  webhooks: Schema.optionalKey(
    Schema.Int.annotate({
      description:
        "Webhook subscriptions that are not stopped. Executor removes the ones it can. One that has to be removed by hand may still exist at the outside service afterwards.",
    }),
  ),
});
export type OrganizationRemoved = typeof OrganizationRemoved.Type;

export const OrganizationRemovalUnavailable = ApiError.define({
  tag: "OrganizationRemovalUnavailable",
  status: 503,
  message: "Executor could not start or read the organization's removal. Try again.",
});
export type OrganizationRemovalUnavailable = typeof OrganizationRemovalUnavailable.Type;

export const OrganizationRemovalStepName = Schema.Literals([
  "unregister-webhooks",
  "clear-history",
  "purge-owner-store",
  "delete-auth-records",
  "resweep-owner-store",
  "cancel-billing",
  "release-icon",
  "purge-packages",
  "finish",
  "cancel-billing-again",
]);
export type OrganizationRemovalStepName = typeof OrganizationRemovalStepName.Type;

// external: a removal keeps the instance it began with, so one that began before instances were
// named this way never reads as restartable.
export const restartableRemoval = (organization: OrganizationId) => `restartable-${organization}`;

export class OrganizationRemovalFailed extends Schema.TaggedError<OrganizationRemovalFailed>()(
  "OrganizationRemovalFailed",
  { organization: Schema.String, step: OrganizationRemovalStepName },
) {
  override get message() {
    return `Organization ${this.organization} removal failed at step ${this.step}`;
  }
}

export interface OrganizationRemovalRetries {
  readonly limit: number;
  readonly delay: string;
  readonly backoff: "constant" | "linear" | "exponential";
}

export interface OrganizationRemovalStepRunner<R = never> {
  <A>(
    name: OrganizationRemovalStepName,
    retries: OrganizationRemovalRetries,
    work: Effect.Effect<A, unknown>,
  ): Effect.Effect<A, OrganizationRemovalFailed, R>;
}

export const OrganizationRemovalRecord = Schema.Struct({
  organization: OrganizationId,
  instance: Schema.NonEmptyString,
  status: Schema.Literals(["held", "erasing", "running", "done"]),
  logo: Schema.NullOr(Schema.String),
});
export type OrganizationRemovalRecord = typeof OrganizationRemovalRecord.Type;

export const HeldOrganization = Schema.Struct({
  id: OrganizationId,
  name: Schema.String,
  slug: Schema.String,
  removedAt: Schema.DateTimeUtcFromDate,
  eraseAt: Schema.DateTimeUtcFromDate,
});
export type HeldOrganization = typeof HeldOrganization.Type;

export const HeldOrganizationNotFound = ApiError.define({
  tag: "HeldOrganizationNotFound",
  status: 404,
  message:
    "You have no deleted organization here that can still be restored. It may be restored already, or its removal has started.",
});
export type HeldOrganizationNotFound = typeof HeldOrganizationNotFound.Type;

export const OrganizationRemovalInput = Schema.Struct({
  organization: OrganizationId,
  services: Schema.optionalKey(Schema.Literal("send-nothing")),
  // external: older code refuses an input with this key, so it can't erase an organization on hold.
  held: Schema.optionalKey(Schema.NonEmptyString),
});
export const decodeOrganizationRemovalInput = Schema.decodeUnknownEffect(OrganizationRemovalInput, {
  onExcessProperty: "error",
});

export interface OrganizationHistoryPosition {
  readonly table: string;
  readonly from: string;
}

export class OrganizationTombstones extends Context.Service<
  OrganizationTombstones,
  (organization: OrganizationId) => Effect.Effect<boolean, OrganizationRemovalUnavailable>
>()("hosted/OrganizationTombstones") {}

export class OrganizationRemovals extends Context.Service<
  OrganizationRemovals,
  {
    readonly begin: (
      organization: OrganizationId,
      instance: string,
    ) => Effect.Effect<OrganizationRemovalRecord, OrganizationRemovalUnavailable>;
    readonly beginForLastOwner: (
      owner: string,
      organizations: ReadonlyArray<OrganizationId>,
    ) => Effect.Effect<ReadonlyArray<OrganizationRemovalRecord>, OrganizationRemovalUnavailable>;
    readonly beginWithoutOwner: (
      organizations: ReadonlyArray<OrganizationId>,
    ) => Effect.Effect<ReadonlyArray<OrganizationRemovalRecord>, OrganizationRemovalUnavailable>;
    readonly hold: (
      organization: OrganizationId,
      options: { readonly by: string | undefined; readonly period: Duration.Input },
    ) => Effect.Effect<OrganizationRemovalRecord, OrganizationRemovalUnavailable>;
    readonly heldFor: (
      owner: string,
    ) => Effect.Effect<ReadonlyArray<HeldOrganization>, OrganizationRemovalUnavailable>;
    readonly restore: (
      organization: OrganizationId,
      owner: string,
    ) => Effect.Effect<boolean, OrganizationRemovalUnavailable>;
    readonly erase: (
      organization: OrganizationId,
      owner: string,
    ) => Effect.Effect<OrganizationRemovalRecord | null, OrganizationRemovalUnavailable>;
    readonly read: (
      organization: OrganizationId,
    ) => Effect.Effect<OrganizationRemovalRecord | null, OrganizationRemovalUnavailable>;
    readonly clearHistory: (
      organization: OrganizationId,
      position?: OrganizationHistoryPosition,
    ) => Effect.Effect<OrganizationHistoryPosition | null, OrganizationRemovalUnavailable>;
    readonly deleteRecord: (
      organization: OrganizationId,
    ) => Effect.Effect<void, OrganizationRemovalUnavailable>;
    readonly recordLogo: (
      organization: OrganizationId,
      logo: string | null,
    ) => Effect.Effect<void, OrganizationRemovalUnavailable>;
    readonly finish: (
      organization: OrganizationId,
    ) => Effect.Effect<void, OrganizationRemovalUnavailable>;
  }
>()("hosted/OrganizationRemovals") {}

export const organizationHoldPeriod = Duration.days(14);

export const OrganizationHoldPeriod = Context.Reference<Duration.Input | null>(
  "hosted/OrganizationHoldPeriod",
  { defaultValue: () => null },
);

export const OrganizationBilling = Context.Reference<{
  readonly cancel: (
    organization: OrganizationId,
    options?: { readonly onlyIf: Effect.Effect<boolean, unknown> },
  ) => Effect.Effect<void, unknown>;
}>("hosted/OrganizationBilling", { defaultValue: () => ({ cancel: () => Effect.void }) });

export const OrganizationPackages = Context.Reference<{
  readonly remove: (owner: OwnerId) => Effect.Effect<void, unknown>;
}>("hosted/OrganizationPackages", { defaultValue: () => ({ remove: () => Effect.void }) });

export const HostedOrganizationRemoval = HttpApiGroup.make("organizationRemoval")
  .add(
    HttpApiEndpoint.get("preview", "/api/organizations/:organization/removal", {
      params: { organization: OrganizationReference },
      success: OrganizationRemoved,
      error: [OrganizationForbidden, AuthenticationUnavailable, StorageError],
    }).annotate(
      OpenApi.Description,
      "Count everything organization removal will delete, including private resources. Requires the owner role. Returns counts without exposing resource names or credentials. Webhooks that have to be removed by hand may still exist at the outside service after the organization is deleted.",
    ),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/api/organizations/:organization", {
      params: { organization: OrganizationReference },
      success: OrganizationRemoved,
      error: [
        OrganizationForbidden,
        Forbidden,
        AuthenticationUnavailable,
        OrganizationRemovalUnavailable,
        StorageError,
        AppWorkflowsActive,
        AccountWorkflowsActive,
      ],
    })
      .annotate(BrowserSessionOnly, true)
      .annotate(
        OpenApi.Description,
        "Delete an organization with every app, account, credential, version and MCP grant it owns. Requires the owner role and a browser session; API keys and OAuth tokens are refused. The request refuses while a workflow or a pinned account is still in flight; otherwise the organization becomes unreachable immediately and a durable workflow completes the erasure.",
      ),
  )
  .middleware(RequireOrganization);

const heldOrganizationErrors = [
  HeldOrganizationNotFound,
  AuthenticationUnavailable,
  OrganizationRemovalUnavailable,
] as const;

export const HostedHeldOrganizations = HttpApiGroup.make("heldOrganizations")
  .add(
    HttpApiEndpoint.get("list", "/api/user/deleted-organizations", {
      success: Schema.Struct({ organizations: Schema.Array(HeldOrganization) }),
      error: [AuthenticationUnavailable, OrganizationRemovalUnavailable],
    }).annotate(
      OpenApi.Description,
      "List the deleted organizations the signed-in user owned that can still be restored, with the time after which each is erased.",
    ),
  )
  .add(
    HttpApiEndpoint.post("restore", "/api/user/deleted-organizations/:organization/restore", {
      params: { organization: OrganizationId },
      success: Schema.Struct({ organization: OrganizationId }),
      error: heldOrganizationErrors,
    }).annotate(
      OpenApi.Description,
      "Restore a deleted organization that is not erased yet, with its members, apps, data, API keys and schedules. Requires the owner role and a browser session. A cancelled plan does not come back.",
    ),
  )
  .add(
    HttpApiEndpoint.delete("erase", "/api/user/deleted-organizations/:organization", {
      params: { organization: OrganizationId },
      success: Schema.Struct({ organization: OrganizationId }),
      error: heldOrganizationErrors,
    }).annotate(
      OpenApi.Description,
      "Erase a deleted organization now instead of on its date. Requires the owner role and a browser session. It can't be restored afterwards.",
    ),
  )
  .middleware(RequireBrowserSession);
