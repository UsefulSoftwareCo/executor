import { SavedDeliveries, SavedDeliveriesReader } from "@executor-js/hosted-server/webhooks";
import { aesGcmCredentials, WebhookId } from "@executor-js/sdk/core";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Config, Effect, Layer, Redacted, Schema } from "effect";
import {
  defaultWebhookOverflowLimits,
  webhookOverflowSetting,
} from "../contracts/webhook-overflow.ts";
import {
  replayedDelivery,
  savingOverflow,
  type WebhookOverflowStorage,
} from "../implementation/webhook-overflow.ts";
import { turnedAway } from "../implementation/webhook-retry.ts";
import { doLocationHintFromEnv } from "./location-hint.ts";
import { cloudEncryptionKey } from "./secrets.ts";
import {
  overflowApiBinding,
  WebhookOverflow,
  WebhookOverflowQueue,
} from "./webhook-overflow-worker.ts";

export const webhookOverflowBinding = Effect.map(
  Config.String(webhookOverflowSetting).pipe(Config.withDefault("off"), Effect.orDie),
  (value) => ({ [webhookOverflowSetting]: value === "on" ? "on" : "off" }),
);

export const cloudWebhookOverflow = Effect.gen(function* () {
  const queue = yield* WebhookOverflowQueue.from(WebhookOverflow);
  const encryptionKey = yield* cloudEncryptionKey;
  const environment = yield* Cloudflare.WorkerEnvironment;
  const encryption = encryptionKey.pipe(
    Effect.provideService(Cloudflare.WorkerEnvironment, environment),
    Effect.flatMap((key) => aesGcmCredentials(key, crypto)),
  );
  const storage: WebhookOverflowStorage<never> = {
    seal: (subscription, content) =>
      Effect.gen(function* () {
        const id = yield* Schema.decodeUnknownEffect(WebhookId)(subscription);
        return yield* (yield* encryption).encrypt(id, Redacted.make(content));
      }),
    open: (subscription, sealed) =>
      Effect.gen(function* () {
        const id = yield* Schema.decodeUnknownEffect(WebhookId)(subscription);
        return Redacted.value(yield* (yield* encryption).decrypt(id, Redacted.make(sealed)));
      }),
    waiting: ({ app, subscription, id }) =>
      queue
        .getByName(app, doLocationHintFromEnv(environment))
        .waiting(subscription, id)
        .pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.timeout(defaultWebhookOverflowLimits.askMs),
          Effect.withSpan("webhook.overflow.ask"),
        ),
    save: (delivery) =>
      queue
        .getByName(delivery.app, doLocationHintFromEnv(environment))
        .save(delivery)
        .pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.timeout(defaultWebhookOverflowLimits.saveMs),
          Effect.mapError((error) => (turnedAway(error) ? "not-saved" : "unclear")),
          Effect.withSpan("webhook.overflow.save"),
        ),
  };
  return {
    saving:
      (environment as Record<string, unknown>)[webhookOverflowSetting] === "on"
        ? savingOverflow(storage)
        : undefined,
    replayed: replayedDelivery(storage),
    reader: Layer.succeed(SavedDeliveriesReader, (app) =>
      queue
        .getByName(app, doLocationHintFromEnv(environment))
        .report()
        .pipe(
          Effect.provide(RuntimeContext.phantom),
          Effect.timeout(defaultWebhookOverflowLimits.saveMs),
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(SavedDeliveries))),
          Effect.withSpan("webhook.overflow.report"),
          Effect.orDie,
        ),
    ),
  };
}).pipe(Effect.orDie);

interface Bindable {
  readonly bind: (
    template: TemplateStringsArray,
    ...args: ReadonlyArray<unknown>
  ) => (binding: { readonly bindings: ReadonlyArray<unknown> }) => Effect.Effect<void>;
}
export const bindWebhookOverflow = (api: { readonly workerName: unknown }) =>
  Effect.gen(function* () {
    const overflow = (yield* WebhookOverflow) as unknown as Bindable;
    yield* overflow.bind`${api}`({
      bindings: [{ type: "service", name: overflowApiBinding, service: api.workerName }],
    });
  });
