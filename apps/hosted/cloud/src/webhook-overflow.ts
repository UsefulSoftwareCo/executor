import { traceHeaders } from "@executor-js/telemetry";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Layer, Option, Schema } from "effect";
import {
  defaultWebhookOverflowLimits,
  type DeliveryToSave,
  type ReplayOutcome,
  replayOutcomeHeader,
  savedDeliveriesPath,
} from "./contracts/webhook-overflow.ts";
import { NativeFetcher } from "./implementation/native-fetcher.ts";
import { replayOutcome, webhookOverflowObject } from "./implementation/webhook-overflow-object.ts";
import { webhookOverflowStore } from "./implementation/webhook-overflow-store.ts";
import { workerIdentity } from "./implementation/worker-identity.ts";
import { workerCode } from "./infrastructure/deploy-bundles.ts";
import { identityBindings } from "./infrastructure/release.ts";
import {
  cloudObservability,
  cloudTelemetry,
  telemetryBindings,
} from "./infrastructure/telemetry.ts";
import {
  overflowApiBinding,
  WebhookOverflow,
  WebhookOverflowQueue,
} from "./infrastructure/webhook-overflow-worker.ts";

const makeQueue = Effect.gen(function* () {
  const identity = yield* workerIdentity;
  const environment = yield* Cloudflare.WorkerEnvironment;
  const send = (delivery: DeliveryToSave) =>
    Effect.gen(function* () {
      const api = Schema.decodeUnknownOption(NativeFetcher)(
        (environment as Record<string, unknown>)[overflowApiBinding],
      );
      if (Option.isNone(api)) return { kind: "refused" } satisfies ReplayOutcome;
      const headers = yield* traceHeaders;
      const outcome = yield* Effect.tryPromise(async () => {
        const response = await api.value.fetch(
          `https://api.internal${savedDeliveriesPath}/${delivery.app}/${delivery.subscription}`,
          { method: "POST", headers, body: Uint8Array.from(delivery.sealed) },
        );
        await response.body?.cancel();
        return replayOutcome(response.status, response.headers.get(replayOutcomeHeader));
      });
      yield* Effect.annotateCurrentSpan({
        "executor.webhook.replay": outcome.kind,
        ...(outcome.kind === "answered" ? { "http.response.status_code": outcome.status } : {}),
      });
      return outcome;
    }).pipe(
      Effect.catch(() =>
        Effect.annotateCurrentSpan("executor.webhook.replay", "unclear").pipe(
          Effect.as<ReplayOutcome>({ kind: "unclear" }),
        ),
      ),
      Effect.withSpan("webhook.overflow.replay", {
        root: true,
        attributes: { "executor.app.id": delivery.app },
      }),
    );
  return Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const object = webhookOverflowObject(
      webhookOverflowStore(state.raw.storage, defaultWebhookOverflowLimits),
      {
        get: state.storage.getAlarm().pipe(Effect.provide(RuntimeContext.phantom)),
        set: (at) => state.storage.setAlarm(at).pipe(Effect.provide(RuntimeContext.phantom)),
      },
      { send, erase: Effect.promise(() => state.raw.storage.deleteAll()) },
      defaultWebhookOverflowLimits,
    );
    return {
      build: () => Effect.succeed(identity),
      waiting: object.waiting,
      save: object.save,
      report: () => object.report,
      alarm: () => object.alarm,
    };
  });
});

export default WebhookOverflow.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    return {
      ...(yield* workerCode("WebhookOverflow", import.meta.url)),
      ...(yield* cloudObservability),
      workersDev: false,
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat", "no_brotli_content_encoding"] },
      env: {
        ...(yield* telemetryBindings("WebhookOverflow")),
        ...(yield* identityBindings("WebhookOverflow")),
      },
    };
  }),
  Effect.succeed({}).pipe(
    Effect.provide(Layer.mergeAll(WebhookOverflowQueue.make(makeQueue), cloudTelemetry)),
  ),
);
