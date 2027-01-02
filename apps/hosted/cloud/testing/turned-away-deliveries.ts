import { RpcCallError } from "alchemy/Rpc";
import { makeControlledClock, requestHeader } from "@executor-js/lab";
import { SupervisorFailed } from "@executor-js/app-data/data-failure";
import { defaultWebhookTransportLimits } from "apps/contracts";
import { Clock, Context, Deferred, Effect, Exit, Fiber, Scheduler, Schema, Tracer } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { RuntimeProtocolFailed, WebhookFailed, webhookCallback } from "@executor-js/sdk/core";
import { makeAppRunner } from "../../../../packages/sdk/src/implementation/app-runner.ts";
import { credentialKey } from "../../../../packages/sdk/src/implementation/credential-handles.ts";
import {
  remoteAppRunner,
  runnerResult,
  serveAppRunner,
} from "../../../../packages/sdk/src/implementation/remote-app-runner.ts";
import { DeliveryNotReceived } from "../../../../packages/sdk/src/implementation/webhooks.ts";
import {
  defaultWebhookRetryLimits,
  type WebhookRetryLimits,
} from "../src/contracts/webhook-retry.ts";
import { cacheCalls } from "../src/implementation/cache-calls.ts";
import {
  LastDeliveryTry,
  WaitingRoom,
  type RepeatedRequest,
  atFreshObject,
  heldUntilAnswered,
  lastTry,
  lateDeliveries,
  notStarted,
  sentOnce,
  webhookRetries,
} from "../src/implementation/webhook-retry.ts";

export const limits = defaultWebhookRetryLimits;
export const waitsFor = sentOnce;

const webhookId = "00000000-0000-4000-8000-000000000000";
export const deliveryUrl = `https://executor.test/api/webhooks/app_${webhookId}/whk_${webhookId}?a=1`;

const Answered = Schema.Struct({ ok: Schema.Literal(true), value: Schema.Json });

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

const unused = () => {
  throw new Error("A delivery asks its object for nothing else");
};
const throughRunner = (
  invoke: () => Effect.Effect<
    { readonly value: Schema.Json; readonly revision: number },
    RpcCallError | RuntimeProtocolFailed | SupervisorFailed
  >,
) =>
  remoteAppRunner(
    serveAppRunner(
      makeAppRunner({
        loader: { get: unused },
        outbound: unused,
        credentialKey: credentialKey("made-up"),
        waitUntil: () => {},
        data: () => ({ invoke, cancel: () => Effect.void, cache: unused }),
      }),
      () => Effect.succeed({ mainModule: "index.js", modules: {}, database: true, protocol: 14 }),
    ),
  ).invoke(
    {
      app: "app_one",
      build: "bld_00000000-0000-4000-8000-000000000000",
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
const buildIsKnown = throughRunner(() =>
  Effect.succeed({ value: { ok: true, value: null }, revision: 1 }),
);

export const busyObject = (
  respond: (call: {
    readonly delivery: number;
    readonly attempt: number;
    readonly at: number;
  }) => CloudflareError | "answered" | "turned-away" | "ending" | { readonly app: Schema.Json },
  limits?: WebhookRetryLimits,
) => {
  const received: Array<{ readonly delivery: number; readonly at: number }> = [];
  const spans = new Map<number, Tracer.NativeSpan>();
  const send = webhookRetries(limits, new WaitingRoom());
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
        if (response === "answered") return { value: { ok: true, value: response }, revision: 1 };
        if (response === "turned-away")
          return yield* new SupervisorFailed({ reason: "storage", kind: "turned-away" });
        if (response === "ending") {
          broken = new RpcCallError({
            method: "invoke",
            cause: new Error("Durable Object reset because its code was updated."),
          });
          return yield* new SupervisorFailed({
            reason: "storage",
            kind: "turned-away",
            ending: true,
          });
        }
        if ("app" in response) return { value: response.app, revision: 1 };
        broken = new RpcCallError({
          method: "invoke",
          cause: Object.assign(new Error(response.message), response),
        });
        return yield* broken;
      });
    };
    const call = throughRunner(() =>
      notStarted(atFreshObject(cacheCalls(connect), (object) => object)),
    );
    return send(chars, call).pipe(
      Effect.withSpan("delivery"),
      Effect.withTracer(tracer),
      Effect.map((answer) => (Schema.is(Answered)(answer) ? answer.value : ("failed" as const))),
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
  const deliverAll = (deliveries: ReadonlyArray<number>, chars: number) =>
    Effect.gen(function* () {
      yield* buildIsKnown;
      const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
      const sent = yield* Effect.forEach(deliveries, (delivery) =>
        Effect.map(clock.track(`delivery ${delivery}`), ({ id, done }) =>
          deliver(delivery, chars).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request(deliveryUrl, { headers: { [requestHeader]: id } }),
              ),
            ),
            Effect.provideService(Clock.Clock, clock.clock),
            Effect.ensuring(done),
          ),
        ),
      );
      const running = yield* Effect.forkChild(Effect.all(sent, { concurrency: "unbounded" }));
      return { advance: clock.advance, running };
    });
  return {
    received,
    burst: (count: number, chars = 1_000, first = 0) =>
      Effect.gen(function* () {
        const { advance, running } = yield* deliverAll(
          Array.from({ length: count }, (_, index) => first + index),
          chars,
        );
        yield* advance("20 seconds");
        return yield* Fiber.join(running);
      }),
    abandon: (count: number) =>
      Effect.gen(function* () {
        const { advance, running } = yield* deliverAll(
          Array.from({ length: count }, (_, index) => index),
          1_000,
        );
        yield* advance("1 second");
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

const answeredBy = (
  executor: Parameters<typeof webhookCallback>[0],
  body: string | Uint8Array<ArrayBuffer>,
  context: Context.Context<never> = Context.empty(),
  announced = `${body.length}`,
) =>
  Effect.gen(function* () {
    const { handler, dispose } = HttpRouter.toWebHandler(
      HttpRouter.add("POST", "/api/webhooks/:appId/:subscriptionId", webhookCallback(executor)),
      { disableLogger: true },
    );
    const id = "00000000-0000-4000-8000-000000000000";
    const response = yield* Effect.promise(() =>
      handler(
        new Request(`https://executor.test/api/webhooks/app_${id}/whk_${id}`, {
          method: "POST",
          headers: { "content-length": announced },
          body,
        }),
        context,
      ),
    );
    const answer = yield* Effect.promise(() => response.text());
    yield* Effect.promise(dispose);
    return { status: response.status, body: answer };
  });

export const callbackAnswer = (received: boolean) => {
  const failed = new WebhookFailed({ reason: "delivery" });
  return answeredBy(
    {
      webhooks: {
        deliver: () =>
          received
            ? Effect.fail(failed)
            : Effect.map(DeliveryNotReceived, (notReceived) => notReceived()).pipe(
                Effect.andThen(failed),
              ),
      },
    },
    "{}",
  );
};

export const heldDeliveries = (custom: WebhookRetryLimits = limits) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const held: Array<"held" | "let go"> = [];
    const { advance, clock } = yield* makeControlledClock(yield* Clock.currentTimeMillis);
    const settle = Effect.repeat(Effect.yieldNow, { times: 20 });
    const hold = heldUntilAnswered(
      (work) =>
        Effect.sync(() => held.push("held")).pipe(
          Effect.andThen(work.pipe(Effect.andThen(Effect.sync(() => held.push("let go"))))),
          Effect.forkIn(scope, { startImmediately: true }),
          Effect.asVoid,
        ),
      custom,
      new WaitingRoom(),
    );
    const start = (handler: Effect.Effect<string, string>, announced?: string) =>
      hold(handler).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request(deliveryUrl, {
              headers: announced === undefined ? {} : { "content-length": announced },
            }),
          ),
        ),
        Effect.provideService(Clock.Clock, clock),
        Effect.forkIn(scope, { startImmediately: true }),
      );
    const cutOffAfter = (steps: number) =>
      start(Effect.never, "1000").pipe(
        Effect.provideService(Scheduler.MaxOpsBeforeYield, steps),
        Effect.flatMap(Fiber.interrupt),
        Effect.andThen(settle),
      );
    const deliver = (end: Exit.Exit<string, string>, announced?: string) =>
      Effect.gen(function* () {
        const ends = yield* Deferred.make<void>();
        const handler = yield* start(Effect.andThen(Deferred.await(ends), end), announced);
        yield* settle;
        return Effect.gen(function* () {
          yield* Deferred.succeed(ends, undefined);
          const answer = yield* Fiber.await(handler);
          yield* settle;
          return answer;
        });
      });
    return { held, deliver, cutOffAfter, advance };
  });

export const mostBytes = defaultWebhookTransportLimits.maxBodyBytes;
export const deliveredApp = `app_${webhookId}`;

export const tracedDelivery = (body: Uint8Array<ArrayBuffer>, announced = `${body.length}`) =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const { status } = yield* answeredBy(
      { webhooks: { deliver: () => Effect.succeed({ status: 204, headers: {}, body: "" }) } },
      body,
      Context.make(Tracer.Tracer, tracer),
      announced,
    );
    const attributes = spans.map((span) => Object.fromEntries(span.attributes));
    const server = spans.find((span) => span.kind === "server")?.attributes;
    const size = server?.get("executor.webhook.body_bytes");
    const refused = server?.has("executor.webhook.refusal") ? server.get("executor.app.id") : false;
    return { status, size, refused, attributes };
  });

export const cloudWebhooks = (
  tries: (received: {
    readonly at: number;
    readonly last: boolean;
  }) => "refused" | "unclear" | "answered",
  custom: WebhookRetryLimits = limits,
  background: "runs" | "refuses" | "loses" = "runs",
) => {
  const received: Array<{
    readonly at: number;
    readonly last: boolean;
    readonly body: string;
    readonly headers: Readonly<Record<string, string>>;
  }> = [];
  const repeated: Array<string> = [];
  const recorded: Array<unknown> = [];
  const lost: Array<unknown> = [];
  const room = new WaitingRoom();
  const executor = {
    webhooks: {
      deliver: (input: {
        readonly request: {
          readonly body: string;
          readonly headers: Readonly<Record<string, string>>;
        };
      }) =>
        Effect.gen(function* () {
          const last = yield* LastDeliveryTry;
          const once = Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis;
            const { [requestHeader]: _, ...headers } = input.request.headers;
            received.push({ at, last, body: input.request.body, headers });
            const outcome = tries({ at, last });
            if (outcome === "answered") return { status: 204, headers: {}, body: "" } as const;
            return yield* new RuntimeProtocolFailed({
              reason: "overloaded",
              ...(outcome === "refused" ? { notSent: true } : {}),
            });
          });
          return yield* (last ? lastTry(once) : webhookRetries(custom, room)(100, once)).pipe(
            Effect.tapError((error) =>
              error.notSent === true
                ? Effect.map(DeliveryNotReceived, (notReceived) => notReceived())
                : Effect.void,
            ),
            Effect.ensuring(
              Effect.map(Effect.orDie(Effect.currentSpan), (span) =>
                recorded.push(span.attributes.get("executor.webhook.retry")),
              ),
            ),
            Effect.withSpan("delivery"),
            Effect.mapError(() => new WebhookFailed({ reason: "delivery" })),
          );
        }),
    },
  };
  return Effect.gen(function* () {
    const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        if (options.name !== "webhook.late_delivery") return span;
        return Object.assign(span, {
          end: (...ended: Parameters<typeof span.end>) => {
            const outcome = span.attributes.get("executor.webhook.retry");
            if (outcome !== undefined) lost.push(outcome);
            Tracer.NativeSpan.prototype.end.apply(span, ended);
          },
        });
      },
    });
    const context = (yield* Effect.context<never>()).pipe(
      Context.add(Clock.Clock, clock.clock),
      Context.add(Tracer.Tracer, tracer),
    );
    const scope = yield* Effect.scope;
    const send = (
      url: string,
      request: RepeatedRequest,
    ): Effect.Effect<{ readonly status: number; readonly body: string }> =>
      Effect.gen(function* () {
        const { id, done } = yield* clock.track(url);
        const headers = { ...request.headers, [requestHeader]: id };
        return yield* Effect.promise(async () => {
          const response = await handler(new Request(url, { ...request, headers }), context);
          return { status: response.status, body: await response.text() };
        }).pipe(Effect.ensuring(done));
      });
    const { handler, dispose } = HttpRouter.toWebHandler(
      HttpRouter.add(
        "*",
        "/api/webhooks/:appId/:subscriptionId",
        lateDeliveries(
          {
            submit: (work) =>
              background === "refuses"
                ? Effect.die("Cloudflare takes no background work")
                : Effect.asVoid(Effect.forkIn(work, scope)),
            send: (url, request) => {
              repeated.push(url);
              return background === "loses"
                ? Promise.reject(new Error("Network connection lost."))
                : Effect.runPromise(send(url, request));
            },
          },
          custom,
          room,
        )(webhookCallback(executor)),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    return {
      received,
      repeated,
      recorded,
      lost,
      advance: clock.advance,
      deliver: (
        options: {
          readonly body?: string;
          readonly sender?: string;
          readonly headers?: Record<string, string>;
        } = {},
      ) =>
        clock.fork(
          send(deliveryUrl, {
            method: "POST",
            headers: {
              "x-github-delivery": "one",
              "x-hub-signature-256": "sha256=abc",
              "user-agent": options.sender ?? "GitHub-Hookshot/1",
              ...options.headers,
            },
            body: new TextEncoder().encode(options.body ?? "{}").buffer,
          }),
        ),
    };
  });
};
