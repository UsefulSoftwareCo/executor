import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createEmulator, EmulatorClient, type ServiceName } from "@executor-js/emulate";
import { Deferred, Effect, PubSub, Redacted, Schema, type Scope } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { freshConnectionHttpClient } from "./fresh-connections.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import { journeyDefaults } from "../contracts/journey.ts";
import type { StandInExchange } from "./fixed-server.ts";
import { emulatePort, type EmulateServerOptions } from "./emulate-server.ts";
import { startBeside } from "./self-host.ts";

export class StandInFailed extends Schema.TaggedError<StandInFailed>()("StandInFailed", {
  service: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `The ${this.service} stand-in did not start: ${this.detail}`;
  }
}

export interface StandIn {
  readonly service: ServiceName;
  readonly url: string;
  readonly client: EmulatorClient;
  readonly completions: Effect.Effect<
    PubSub.Subscription<{ readonly method: string; readonly path: string }>,
    never,
    Scope.Scope
  >;
}

const failed = (service: string) => (cause: unknown) =>
  new StandInFailed({
    service,
    detail: cause instanceof Error ? cause.message : String(cause),
  });

export interface StandInOptions {
  readonly strict?: boolean;
}

export const standIn = (service: ServiceName, options: StandInOptions = {}) =>
  Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          createEmulator({
            service,
            port: 0,
            hostname: "127.0.0.1",
            strict: options.strict === true,
          }),
        catch: failed(service),
      }),
      (emulator) => Effect.promise(() => emulator.close()),
    );
    const url = `http://127.0.0.1:${client.port}`;
    if (client.url !== url)
      return yield* failed(service)(
        `it advertises ${client.url} instead of ${url}; unset EMULATE_BASE_URL and PORTLESS_URL`,
      );
    const completions = yield* PubSub.unbounded<{ method: string; path: string }>();
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        client.onRequest(({ method, path }) => PubSub.publishUnsafe(completions, { method, path })),
      ),
      (stop) => Effect.sync(stop),
    );
    const made: StandIn = {
      service,
      url,
      client,
      completions: PubSub.subscribe(completions),
    };
    return made;
  });

const Mail = Schema.Struct({
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  text: Schema.optional(Schema.NullOr(Schema.String)),
  html: Schema.optional(Schema.NullOr(Schema.String)),
});
export type Mail = typeof Mail.Type;

const MailState = Schema.Struct({
  collections: Schema.Struct({
    "resend.emails": Schema.optional(Schema.Struct({ items: Schema.Array(Mail) })),
  }),
});

export const mailbox = (mail: StandIn) => {
  const delivered = Effect.tryPromise({
    try: () => mail.client.state(),
    catch: failed(mail.service),
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(MailState)),
    Effect.map((state) => state.collections["resend.emails"]?.items ?? []),
    Effect.mapError((error) => failed(mail.service)(error)),
  );
  const sentTo = (address: string) =>
    delivered.pipe(Effect.map((all) => all.filter((message) => message.to.includes(address))));
  return {
    sentTo,
    next: (address: string, after: number) =>
      Effect.scoped(
        Effect.gen(function* () {
          const completions = yield* mail.completions;
          while (true) {
            const messages = yield* sentTo(address);
            if (messages.length > after) return messages[after]!;
            let request = yield* PubSub.take(completions);
            while (request.method !== "POST" || request.path !== "/emails")
              request = yield* PubSub.take(completions);
          }
        }),
      ),
  };
};

export const nextAtStandIn = (stand: StandIn, method: string, path: string) =>
  Effect.gen(function* () {
    const completions = yield* stand.completions;
    return Effect.gen(function* () {
      let request = yield* PubSub.take(completions);
      while (request.method !== method || request.path !== path)
        request = yield* PubSub.take(completions);
    }).pipe(
      Effect.timeoutOrElse({
        duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
        orElse: () =>
          Effect.fail(
            new StandInFailed({
              service: stand.service,
              detail: `received no ${method} ${path} within ${scaledText(journeyDefaults.stepWithinSeconds)}`,
            }),
          ),
      }),
    );
  });

export const signInCode = (message: Mail) => {
  const body = `${message.text ?? ""}\n${message.html ?? ""}`;
  const code = /\b(\d{6})\b/u.exec(body)?.[1];
  return code === undefined ? undefined : Redacted.make(code);
};

export const standInExchanges = (stand: StandIn) =>
  Effect.tryPromise({
    try: () => stand.client.ledger.list(),
    catch: failed(stand.service),
  }).pipe(
    Effect.map((entries) =>
      entries
        .toSorted((left, right) => (left.timestamp < right.timestamp ? -1 : 1))
        .map((entry) => ({
          from: stand.service,
          method: entry.method,
          path: entry.path,
          status: entry.response.status,
          ...(entry.operationId === undefined ? {} : { request: { operation: entry.operationId } }),
        })),
    ),
    Effect.orElseSucceed(() => []),
  );

export const mintOAuthClient = (stand: StandIn, redirectUri: string) =>
  Effect.tryPromise({
    try: () =>
      stand.client.credentials.mint({
        type: "oauth-authorization-code",
        name: "Executor",
        redirect_uris: [redirectUri],
      }),
    catch: failed(stand.service),
  });

export const seedStandIn = (stand: StandIn, seed: unknown) =>
  Effect.tryPromise({ try: () => stand.client.seed(seed), catch: failed(stand.service) });

export const actAtStandIn = (
  stand: StandIn,
  login: string,
  request: { readonly method: "POST" | "DELETE"; readonly path: string; readonly body?: unknown },
) =>
  Effect.gen(function* () {
    const issued = yield* Effect.tryPromise({
      try: () => stand.client.credentials.mint({ type: "bearer-token", login }),
      catch: failed(stand.service),
    });
    const client = yield* HttpClient.HttpClient;
    const sent = HttpClientRequest.make(request.method)(`${stand.url}${request.path}`).pipe(
      HttpClientRequest.bearerToken(issued.token ?? ""),
      HttpClientRequest.acceptJson,
    );
    const response = yield* client
      .execute(
        request.body === undefined ? sent : HttpClientRequest.bodyJsonUnsafe(sent, request.body),
      )
      .pipe(Effect.mapError(failed(stand.service)));
    if (response.status >= 300)
      return yield* failed(stand.service)(
        `${request.method} ${request.path} answered ${response.status}`,
      );
    return response.status;
  }).pipe(Effect.provide(freshConnectionHttpClient));

export interface StandInDeliveries {
  readonly expect: Effect.Effect<Effect.Effect<StandInExchange, StandInFailed>>;
  readonly exchanges: Effect.Effect<ReadonlyArray<StandInExchange>>;
}

const deliveryHeaders = ["x-github-event"] as const;
const deliveryWithinSeconds = 60;

export const observeDeliveries = (stand: StandIn) =>
  Effect.gen(function* () {
    const sent: Array<StandInExchange> = [];
    const waiting: Array<(exchange: StandInExchange) => void> = [];
    const original = globalThis.fetch;
    const delivering = (init: RequestInit | undefined) => {
      const headers = new Headers(init?.headers);
      return deliveryHeaders.some((name) => headers.has(name));
    };
    const observed: typeof fetch = async (input, init) => {
      const response = await original(input, init);
      if (!delivering(init)) return response;
      const url = new URL(input instanceof Request ? input.url : input);
      const exchange: StandInExchange = {
        from: stand.service,
        method: init?.method ?? "POST",
        path: url.pathname,
        status: response.status,
        request: { event: new Headers(init?.headers).get("x-github-event") ?? "" },
      };
      sent.push(exchange);
      for (const found of waiting.splice(0)) found(exchange);
      return response;
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        globalThis.fetch = observed;
      }),
      () =>
        Effect.sync(() => {
          if (globalThis.fetch === observed) globalThis.fetch = original;
        }),
    );
    return {
      expect: Effect.gen(function* () {
        const found = yield* Deferred.make<StandInExchange>();
        waiting.push((exchange) => Deferred.doneUnsafe(found, Effect.succeed(exchange)));
        return Deferred.await(found).pipe(
          Effect.timeoutOrElse({
            duration: `${scaled(deliveryWithinSeconds)} seconds`,
            orElse: () =>
              Effect.fail(
                new StandInFailed({
                  service: stand.service,
                  detail: `sent no delivery that was answered within ${scaledText(deliveryWithinSeconds)}`,
                }),
              ),
          }),
        );
      }),
      exchanges: Effect.sync(() => [...sent]),
    } satisfies StandInDeliveries;
  });

const EmulateLine = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ready"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("request"), method: Schema.String, path: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("delivery"),
    method: Schema.String,
    path: Schema.String,
    status: Schema.Number,
    event: Schema.String,
  }),
]);
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(EmulateLine));

const storeRoot = "/store";

const emulateEntry = () => {
  const installed = realpathSync(
    fileURLToPath(new URL("../../node_modules/@executor-js/emulate", import.meta.url)),
  );
  const marker = "/node_modules/.bun/";
  const at = installed.indexOf(marker);
  if (at === -1) throw new Error(`@executor-js/emulate is not in a bun store: ${installed}`);
  return {
    store: installed.slice(0, at + marker.length - 1),
    entry: `${storeRoot}/${installed.slice(at + marker.length)}/dist/api.js`,
  };
};

export interface StandInBeside {
  readonly standIn: StandIn;
  readonly deliveries: StandInDeliveries;
  readonly origin: string;
}

export const standInBeside = (
  network: string,
  options: {
    readonly service: ServiceName;
    readonly strict: boolean;
    readonly logFile: string;
  },
) =>
  Effect.gen(function* () {
    const located = yield* Effect.try({
      try: emulateEntry,
      catch: failed(options.service),
    });
    const completions = yield* PubSub.unbounded<{ method: string; path: string }>();
    const sent: Array<StandInExchange> = [];
    const waiting: Array<(exchange: StandInExchange) => void> = [];
    const onLine = (text: string) => {
      const line = decodeLine(text);
      if (line._tag === "None") return;
      if (line.value.kind === "request")
        PubSub.publishUnsafe(completions, { method: line.value.method, path: line.value.path });
      if (line.value.kind === "delivery") {
        const exchange: StandInExchange = {
          from: options.service,
          method: line.value.method,
          path: line.value.path,
          status: line.value.status,
          request: { event: line.value.event },
        };
        sent.push(exchange);
        for (const found of waiting.splice(0)) found(exchange);
      }
    };
    const server: EmulateServerOptions = {
      entry: located.entry,
      service: options.service,
      strict: options.strict,
    };
    const started = yield* startBeside(network, {
      suffix: options.service,
      step: "stand-in",
      script: "emulate-server.ts",
      mounts: [[located.store, storeRoot]],
      args: [JSON.stringify(server)],
      port: emulatePort,
      ready: (text) => {
        const line = decodeLine(text);
        return line._tag === "Some" && line.value.kind === "ready";
      },
      logFile: options.logFile,
      onLine,
    }).pipe(Effect.mapError((error) => failed(options.service)(error)));
    const standIn: StandIn = {
      service: options.service,
      url: started.url,
      client: new EmulatorClient(started.url),
      completions: PubSub.subscribe(completions),
    };
    const deliveries: StandInDeliveries = {
      expect: Effect.gen(function* () {
        const found = yield* Deferred.make<StandInExchange>();
        waiting.push((exchange) => Deferred.doneUnsafe(found, Effect.succeed(exchange)));
        return Deferred.await(found).pipe(
          Effect.timeoutOrElse({
            duration: `${scaled(deliveryWithinSeconds)} seconds`,
            orElse: () =>
              Effect.fail(
                new StandInFailed({
                  service: options.service,
                  detail: `sent no delivery that was answered within ${scaledText(deliveryWithinSeconds)}`,
                }),
              ),
          }),
        );
      }),
      exchanges: Effect.sync(() => [...sent]),
    };
    return { standIn, deliveries, origin: new URL(started.url).origin } satisfies StandInBeside;
  });
