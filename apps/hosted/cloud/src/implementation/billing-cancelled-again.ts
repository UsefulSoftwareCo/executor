import type { OrganizationId } from "@executor-js/hosted-server";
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

export const reportCancelledAgain =
  (organization: OrganizationId) =>
  (result: { readonly customerId: string; readonly cancelled: ReadonlyArray<string> }) =>
    result.cancelled.length === 0
      ? Effect.void
      : reportCloudFailure(
          Cause.fail(new BillingCancelledAgain({ organization, customerId: result.customerId })),
        );
