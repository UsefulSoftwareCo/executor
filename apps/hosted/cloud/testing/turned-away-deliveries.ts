import { RpcCallError } from "alchemy/Rpc";
import { Clock, Context, Effect, Fiber, Tracer } from "effect";
import { HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";
import { RuntimeProtocolFailed, WebhookFailed, webhookCallback } from "@executor-js/sdk/core";
import {
  remoteAppRunner,
  runnerResult,
} from "../../../../packages/sdk/src/implementation/remote-app-runner.ts";
import { DeliveryNotReceived } from "../../../../packages/sdk/src/implementation/webhooks.ts";
import {
  defaultWebhookRetryLimits,
  type WebhookRetryLimits,
} from "../src/contracts/webhook-retry.ts";
import { notStarted, sentOnce, webhookRetries } from "../src/implementation/webhook-retry.ts";

export const limits = defaultWebhookRetryLimits;
export const waitsFor = sentOnce;

interface CloudflareError {
  readonly message: string;
  readonly overloaded?: boolean;
  readonly retryable?: boolean;
  readonly remote?: boolean;
}
export const fullQueue: CloudflareError = {
  message: "Durable Object is overloaded. Requests queued for too long.",
  overloaded: true,
};

export const busyObject = (
  respond: (call: {
    readonly delivery: number;
    readonly attempt: number;
    readonly at: number;
  }) => CloudflareError | "answered",
  limits?: WebhookRetryLimits,
) => {
  const received: Array<{ readonly delivery: number; readonly at: number }> = [];
  const spans = new Map<number, Tracer.NativeSpan>();
  const send = webhookRetries(limits);
  const attempts = new Map<number, number>();
  const deliver = (delivery: number, chars: number) => {
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        if (options.name === "delivery") spans.set(delivery, span);
        return span;
      },
    });
    const connect = () => {
      let broken: RpcCallError | undefined;
      return Effect.gen(function* () {
        if (broken !== undefined) return yield* broken;
        const at = yield* Clock.currentTimeMillis;
        received.push({ delivery, at });
        const attempt = (attempts.get(delivery) ?? 0) + 1;
        attempts.set(delivery, attempt);
        const response = respond({ delivery, attempt, at });
        if (response === "answered") return JSON.stringify({ ok: true, value: response });
        broken = new RpcCallError({
          method: "run",
          cause: Object.assign(new Error(response.message), response),
        });
        return yield* broken;
      });
    };
    const call = remoteAppRunner({
      invoke: () => notStarted(connect()),
      declare: () => Effect.die("A delivery declares nothing"),
    }).invoke(
      {
        app: "app_one",
        build: "bld_one",
        database: true,
        command: { operation: "webhooks" },
        accounts: { app: {} },
        headers: {},
      },
      {
        load: () => Promise.reject(new Error("A delivery loads nothing here")),
        elicit: null,
        controls: null,
      },
    );
    return send(chars, call).pipe(
      Effect.withSpan("delivery"),
      Effect.withTracer(tracer),
      Effect.catch((error) =>
        Effect.succeed(
          error._tag === "RuntimeProtocolFailed" && error.notSent === true
            ? ("not received" as const)
            : ("failed" as const),
        ),
      ),
      Effect.flatMap((outcome) =>
        Effect.map(Clock.currentTimeMillis, (at) => ({
          outcome,
          at,
          recorded: spans.get(delivery)?.attributes.get("executor.webhook.retry"),
        })),
      ),
    );
  };
  return {
    received,
    burst: (count: number, chars = 1_000, first = 0) =>
      Effect.gen(function* () {
        const running = yield* Effect.forEach(
          Array.from({ length: count }, (_, index) => first + index),
          (index) => deliver(index, chars),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("20 seconds");
        return yield* Fiber.join(running);
      }),
    abandon: (count: number) =>
      Effect.gen(function* () {
        const running = yield* Effect.forEach(
          Array.from({ length: count }, (_, index) => index),
          (index) => deliver(index, 1_000),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* Fiber.interrupt(running);
      }),
  };
};

export const refusalThroughRunner = (reason: "overloaded") => {
  const refusal = new RuntimeProtocolFailed({ reason, notSent: true });
  return Effect.map(Effect.flip(runnerResult(Effect.fail(refusal))), (failure) => ({
    kept: failure._tag === "RuntimeProtocolFailed" && failure.notSent === true,
  }));
};

export const callbackAnswer = (received: boolean) =>
  Effect.gen(function* () {
    const failed = new WebhookFailed({ reason: "delivery" });
    const executor = {
      webhooks: {
        deliver: () =>
          received
            ? Effect.fail(failed)
            : Effect.map(DeliveryNotReceived, (notReceived) => notReceived()).pipe(
                Effect.andThen(failed),
              ),
      },
    };
    const { handler, dispose } = HttpRouter.toWebHandler(
      HttpRouter.add("POST", "/api/webhooks/:appId/:subscriptionId", webhookCallback(executor)),
      { disableLogger: true },
    );
    const id = "00000000-0000-4000-8000-000000000000";
    const response = yield* Effect.promise(() =>
      handler(
        new Request(`https://executor.test/api/webhooks/app_${id}/whk_${id}`, {
          method: "POST",
          body: "{}",
        }),
        Context.empty(),
      ),
    );
    const body = yield* Effect.promise(() => response.text());
    yield* Effect.promise(dispose);
    return { status: response.status, body };
  });
