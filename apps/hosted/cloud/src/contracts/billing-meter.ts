import { Context, Effect } from "effect";
import type { OrganizationId } from "@executor-js/hosted-server";
import { BillingUnavailable } from "./billing.ts";
import type { JobOutcome } from "./job-outcome.ts";

export class BillingMeter extends Context.Service<
  BillingMeter,
  {
    readonly memberLimit: (
      organization: OrganizationId,
    ) => Effect.Effect<number, BillingUnavailable>;
    readonly syncSeats: (organization: OrganizationId) => Effect.Effect<void, BillingUnavailable>;
    readonly reconcileSeats: Effect.Effect<JobOutcome, BillingUnavailable>;
  }
>()("cloud/BillingMeter") {}
