import { Effect } from "effect";
import { BillingUnavailable } from "../contracts/billing.ts";

interface Subscription {
  readonly id?: string;
  readonly planId: string;
  readonly status: string;
}

export const endPlans = <E, F>(options: {
  readonly list: Effect.Effect<ReadonlyArray<Subscription>, E>;
  readonly free: string | undefined;
  readonly onlyIf: Effect.Effect<boolean, unknown> | undefined;
  readonly end: (plan: {
    readonly planId: string;
    readonly subscriptionId?: string;
  }) => Effect.Effect<unknown, F>;
}) =>
  Effect.gen(function* () {
    const { free, onlyIf, end } = options;
    const ending = (yield* options.list)
      .filter(({ planId, status }) => status !== "expired" && planId !== free)
      // external: ending the current plan also drops the scheduled one, and Autumn then answers 404 for it.
      .toSorted((a, b) => Number(b.status === "scheduled") - Number(a.status === "scheduled"));
    if (onlyIf !== undefined) {
      // external: without its ID a cancellation would end whichever plan has that name when it arrives.
      if (ending.some(({ id }) => id === undefined)) return yield* new BillingUnavailable();
      if (!(yield* Effect.mapError(onlyIf, () => new BillingUnavailable()))) return [];
    }
    yield* Effect.forEach(
      ending,
      ({ id, planId }) => end({ planId, ...(id === undefined ? {} : { subscriptionId: id }) }),
      { discard: true },
    );
    return ending.map(({ planId }) => planId);
  });
