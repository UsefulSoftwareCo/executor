import type { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import type { Effect } from "effect";
import type { ObjectBuildReporting } from "../contracts/release.ts";
import type {
  DeliveryToSave,
  SavedDeliveries,
  SaveOutcome,
} from "../contracts/webhook-overflow.ts";

interface Overflow {
  readonly waiting: (
    subscription: string,
    id: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly save: (delivery: DeliveryToSave) => Effect.Effect<SaveOutcome, never, RuntimeContext>;
  readonly report: () => Effect.Effect<ReadonlyArray<SavedDeliveries>, never, RuntimeContext>;
  readonly alarm: () => Effect.Effect<void, never, RuntimeContext>;
}

export class WebhookOverflowQueue extends Cloudflare.DurableObject<
  WebhookOverflowQueue,
  Overflow & ObjectBuildReporting
>()("WebhookOverflowQueue") {}

// external: a Worker can't be rolled back past a deploy that adds a Durable Object class to it, so this class has a Worker of its own and the API keeps its instant rollback.
export class WebhookOverflow extends Cloudflare.Worker<WebhookOverflow, {}, WebhookOverflowQueue>()(
  "WebhookOverflow",
) {}

export const overflowApiBinding = "DELIVERIES_API";
