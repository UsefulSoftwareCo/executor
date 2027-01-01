import type { OrganizationId } from "@executor-js/hosted-server";
import { recordAs } from "@executor-js/utils/recorded-message";
import { Cause, Effect, Schema } from "effect";
import { reportCloudFailure } from "./error-reporting.ts";

class BillingCancelledAgain extends Schema.TaggedError<BillingCancelledAgain>()(
  "BillingCancelledAgain",
  { organization: Schema.String, customerId: Schema.String },
) {
  override get message() {
    return `Billing of organization ${this.organization} was cancelled again for billing customer ${this.customerId}`;
  }
}

class BillingCancelledOnReturn extends Schema.TaggedError<BillingCancelledOnReturn>()(
  "BillingCancelledOnReturn",
  { organization: Schema.String, customerId: Schema.String },
) {
  override get message() {
    return `Plans of billing customer ${this.customerId} may have been cancelled while organization ${this.organization} may have been restored`;
  }
}

const report = (error: BillingCancelledAgain | BillingCancelledOnReturn) =>
  reportCloudFailure(Cause.fail(recordAs(error, error.message)));

export const reportCancelledAgain =
  (organization: OrganizationId) =>
  (result: { readonly customerId: string; readonly cancelled: ReadonlyArray<string> }) =>
    result.cancelled.length === 0
      ? Effect.void
      : report(new BillingCancelledAgain({ organization, customerId: result.customerId }));

export const reportCancelledOnReturn = (
  ids: { readonly organization: OrganizationId; readonly customerId: string },
  removed: Effect.Effect<boolean, unknown>,
) =>
  removed.pipe(
    Effect.catch(() => Effect.succeed(false)),
    Effect.flatMap((stillRemoved) =>
      stillRemoved ? Effect.void : report(new BillingCancelledOnReturn(ids)),
    ),
  );
