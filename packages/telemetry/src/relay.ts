import {
  Array as Arr,
  Cause,
  Clock,
  Context,
  Effect,
  FiberSet,
  Layer,
  Logger,
  Metric,
  Option,
  Redacted,
  References,
  Schema,
  Scope,
  Semaphore,
  Tracer,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { OtlpResource } from "effect/observability";
import { CurrentTelemetryConfig } from "./config.ts";
import { spanAttributes } from "./span-attributes.ts";
import { retryTelemetryExport, telemetryHttpClient } from "./transport.ts";
import { recordExportFailure } from "./measurements.ts";
import { appLog, appSpan } from "./app-records.ts";

const forwarder = Effect.gen(function* () {
  const fibers = yield* FiberSet.make();
  const sender = yield* Semaphore.make(1);
  const pending: Array<Forward & { readonly size: number }> = [];
  let queued = 0;
  const failed = (reason: "capacity" | "timeout" | "relay" | "shutdown") =>
    recordExportFailure("app", reason);
  const take = () => {
    let size = 0;
    let count = 0;
    while (count < pending.length && (count === 0 || size + pending[count]!.size <= exportBudget))
      size += pending[count++]!.size;
    queued -= size;
    return pending.splice(0, count);
  };
  let closing = false;
  let deadlineWhileClosing = false;
  const sendAll: Effect.Effect<void> = Effect.suspend(() => {
    const forwards = take();
    return forwards.length === 0
      ? Effect.void
      : exportForwards(forwards, "executor-app").pipe(
          Effect.catchTag("TimeoutError", () =>
            Effect.sync(() => {
              if (closing) deadlineWhileClosing = true;
            }).pipe(Effect.andThen(failed("timeout"))),
          ),
          Effect.catch(() => failed("relay")),
          Effect.andThen(sendAll),
        );
  });
  const drain: Effect.Effect<void> = Effect.suspend(() =>
    sender
      .withPermitsIfAvailable(1)(sendAll)
      .pipe(
        Effect.flatMap((sent) => (Option.isSome(sent) && pending.length > 0 ? drain : Effect.void)),
      ),
  );
  const reportWait = yield* TelemetryWaitReport;
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closing = true;
    }).pipe(
      Effect.andThen(FiberSet.awaitEmpty(fibers)),
      Effect.timeoutOption("3 seconds"),
      Effect.tap((drained) =>
        Option.isNone(drained) || deadlineWhileClosing ? reportWait("forwarder") : Effect.void,
      ),
      Effect.flatMap((drained) =>
        Option.isNone(drained) || pending.length > 0 ? failed("shutdown") : Effect.void,
      ),
    ),
  );
  return (batch: TelemetryBatch, traceId: string, source: TelemetrySource) =>
    Effect.suspend(() => {
      const size = [...batch.traces, ...batch.logs].reduce((total, body) => total + body.length, 0);
      if (queued + size > queueBudget) return failed("capacity");
      pending.push({ batch, traceId, source, size });
      queued += size;
      return FiberSet.run(fibers, drain).pipe(Effect.asVoid);
    });
});

export type TelemetryWait = "forwarder" | "analytics";
export const TelemetryWaitReport = Context.Reference<(wait: TelemetryWait) => Effect.Effect<void>>(
  "@executor-js/telemetry/TelemetryWaitReport",
  { defaultValue: () => () => Effect.void },
);

export const TelemetryDrainScope = Context.Reference<Scope.Scope | undefined>(
  "@executor-js/telemetry/TelemetryDrainScope",
  { defaultValue: () => undefined },
);

export const makeTelemetryForwarder = Effect.flatMap(TelemetryDrainScope, (scope) =>
  scope === undefined
    ? forwarder
    : Effect.flatMap(Scope.fork(scope, "sequential"), (own) => Scope.provide(forwarder, own)),
);

const queueBudget = 8 * 1_048_576;
const exportBudget = 4 * 1_048_576;

const payloadBytes = 262_144;
const waitingForParentBudget = 4 * payloadBytes;
const encoder = new TextEncoder();
const Payload = Schema.String.check(
  Schema.isMaxLength(payloadBytes),
  Schema.makeFilter((body) => encoder.encode(body).byteLength <= payloadBytes),
);
export const TelemetryBatch = Schema.Struct({
  traces: Schema.Array(Payload).check(Schema.isMaxLength(4)),
  logs: Schema.Array(Payload).check(Schema.isMaxLength(4)),
  dropped: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TelemetryBatch = typeof TelemetryBatch.Type;

const randomHex = (length: number): string => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(length / 2));
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
};

const spanKindCode: Record<Tracer.SpanKind, number> = {
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5,
};

const severityNumberOf = (level: string): number => {
  switch (level) {
    case "Trace":
      return 1;
    case "Debug":
      return 5;
    case "Info":
      return 9;
    case "Warn":
      return 13;
    case "Error":
      return 17;
    case "Fatal":
      return 21;
    default:
      return 0;
  }
};

const nanosPerMilli = 1_000_000n;

export const collectTelemetry = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const clockService = yield* Clock.Clock;
    const traces = recordPacker('{"resourceSpans":[{"scopeSpans":[{"spans":[', "]}]}]}");
    const logs = recordPacker('{"resourceLogs":[{"scopeLogs":[{"logRecords":[', "]}]}]}");
    let dropped = 0;
    const clockType =
      "WebSocketPair" in globalThis ? ("cloudflare-io" as const) : ("system" as const);
    const config = {
      service: "executor-app",
      version: "invocation",
      environment: "isolated",
      clock: clockType,
      traces: { url: "http://telemetry.internal/v1/traces" },
      logs: { url: "http://telemetry.internal/v1/logs" },
    };
    type PendingSpan = { readonly spanId: string; readonly encoded: string; readonly size: number };
    const pending = new Map<string, PendingSpan[] | "dropped">();
    let pendingBytes = 0;
    let batchFinished = false;
    const pack = (entry: PendingSpan, include: boolean) => {
      const ready = [{ span: entry, keep: include }];
      for (const { span, keep } of ready) {
        const children = pending.get(span.spanId);
        const kept = keep && traces.append(span.encoded, span.size);
        if (kept) pending.delete(span.spanId);
        else {
          dropped++;
          pending.set(span.spanId, "dropped");
        }
        if (children === undefined || children === "dropped") continue;
        for (const child of children) {
          pendingBytes -= child.size;
          ready.push({ span: child, keep: kept });
        }
      }
    };
    const directTracer = Tracer.make({
      span(options) {
        let traceIdValue: string | undefined;
        let spanIdValue: string | undefined;
        let attributesMap: Map<string, unknown> | undefined;
        let eventsList:
          | Array<readonly [string, bigint, Record<string, unknown> | undefined]>
          | undefined;
        const linksList: Array<Tracer.SpanLink> = [...options.links];
        let status: Tracer.SpanStatus = { _tag: "Started", startTime: options.startTime };
        const span: Tracer.Span = {
          _tag: "Span",
          name: options.name,
          parent: options.parent,
          annotations: options.annotations,
          links: linksList,
          kind: options.kind,
          sampled: options.sampled,
          get traceId() {
            return (traceIdValue ??= Option.isSome(options.parent)
              ? options.parent.value.traceId
              : randomHex(32));
          },
          get spanId() {
            return (spanIdValue ??= randomHex(16));
          },
          get attributes() {
            return (attributesMap ??= new Map());
          },
          get status() {
            return status;
          },
          attribute(key, value) {
            if (status._tag === "Ended") return;
            (attributesMap ??= new Map()).set(key, value);
          },
          event(name, startTime, attributes) {
            if (status._tag === "Ended") return;
            (eventsList ??= []).push([name, startTime, attributes]);
          },
          addLinks(links) {
            if (status._tag === "Ended") return;
            linksList.push(...links);
          },
          end(endTime, exit) {
            if (status._tag === "Ended") return;
            status = { _tag: "Ended", startTime: status.startTime, endTime, exit };
            if (!options.sampled || batchFinished) return;
            const attributes =
              attributesMap === undefined ? [] : OtlpResource.entriesToAttributes(attributesMap);
            const events: Array<Record<string, unknown>> = [];
            if (eventsList !== undefined) {
              for (let i = 0; i < eventsList.length; i++) {
                const [name, startTime, evAttrs] = eventsList[i]!;
                events.push({
                  name,
                  timeUnixNano: String(startTime),
                  attributes: evAttrs
                    ? OtlpResource.entriesToAttributes(Object.entries(evAttrs))
                    : [],
                  droppedAttributesCount: 0,
                });
              }
            }
            let otelStatus: { code: number; message?: string };
            if (exit._tag === "Success") {
              otelStatus = { code: 0 };
            } else if (Cause.hasInterruptsOnly(exit.cause)) {
              otelStatus = { code: 0 };
              attributes.push({ key: "effect.fiber.interrupted", value: { boolValue: true } });
            } else {
              const errors = Cause.prettyErrors(exit.cause, { includeCauseInStack: true });
              otelStatus =
                errors.length > 0 ? { code: 2, message: errors[0]!.message } : { code: 0 };
              for (const error of errors) {
                events.push({
                  name: "exception",
                  timeUnixNano: String(endTime),
                  droppedAttributesCount: 0,
                  attributes: [
                    { key: "exception.type", value: { stringValue: error.name } },
                    { key: "exception.message", value: { stringValue: error.message } },
                    {
                      key: "exception.stacktrace",
                      value: { stringValue: error.stack ?? "No stack trace available" },
                    },
                  ],
                });
              }
            }
            const links = linksList.map((link) => ({
              traceId: link.span.traceId.padStart(32, "0"),
              spanId: link.span.spanId,
              attributes: OtlpResource.entriesToAttributes(Object.entries(link.attributes)),
              droppedAttributesCount: 0,
            }));
            const record: Record<string, unknown> = {
              traceId: span.traceId.padStart(32, "0"),
              spanId: span.spanId,
              ...(Option.isSome(options.parent)
                ? { parentSpanId: options.parent.value.spanId }
                : {}),
              name: options.name,
              kind: spanKindCode[options.kind] ?? 1,
              startTimeUnixNano: String(status.startTime),
              endTimeUnixNano: String(endTime),
              attributes,
              droppedAttributesCount: 0,
              events,
              droppedEventsCount: 0,
              status: otelStatus,
              links,
              droppedLinksCount: 0,
            };
            const encoded = JSON.stringify(record);
            const size = encoder.encode(encoded).byteLength;
            const entry = { spanId: span.spanId, encoded, size };
            const parent = Option.isSome(options.parent)
              ? pending.get(options.parent.value.spanId)
              : undefined;
            if (parent === undefined) return pack(entry, true);
            if (
              parent === "dropped" ||
              size > payloadBytes ||
              pendingBytes + size > waitingForParentBudget
            )
              return pack(entry, false);
            pendingBytes += size;
            parent.push(entry);
          },
        };
        if (options.sampled && !batchFinished) pending.set(span.spanId, []);
        return span;
      },
    });
    const directLogger = Logger.make((options) => {
      if (batchFinished) return;
      const observedTime = clockService.currentTimeNanosUnsafe().toString();
      const eventMillis = options.date.getTime();
      const eventTime = (BigInt(eventMillis) * nanosPerMilli).toString();
      const attributes: Record<string, unknown> = {
        ...options.fiber.getRef(References.CurrentLogAnnotations),
      };
      attributes["effect.fiberId"] = options.fiber.id;
      for (const [label, startTime] of options.fiber.getRef(References.CurrentLogSpans)) {
        attributes[`effect.log_span.${label}`] = eventMillis - startTime;
      }
      const errors = Cause.prettyErrors(options.cause, { includeCauseInStack: true });
      if (errors.length > 0) {
        attributes["exception.type"] = errors[0]!.name;
        attributes["exception.message"] = errors[0]!.message;
        attributes["exception.stacktrace"] = errors.map((error) => error.stack).join("\n");
      }
      const message = Arr.ensure(options.message);
      const fiberSpan = Option.getOrUndefined(
        Context.getOption(options.fiber.context, Tracer.ParentSpan),
      );
      const logRecord: Record<string, unknown> = {
        severityNumber: severityNumberOf(options.logLevel),
        severityText: options.logLevel,
        timeUnixNano: eventTime,
        observedTimeUnixNano: observedTime,
        attributes: OtlpResource.entriesToAttributes(Object.entries(attributes)),
        body: OtlpResource.unknownToAttributeValue(message.length === 1 ? message[0] : message),
        droppedAttributesCount: 0,
      };
      if (fiberSpan !== undefined) {
        logRecord.traceId = fiberSpan.traceId.padStart(32, "0");
        logRecord.spanId = fiberSpan.spanId;
      }
      if (!logs.append(JSON.stringify(logRecord))) dropped++;
    });
    const console = Logger.withConsoleError(Logger.formatJson);
    const layer = Layer.mergeAll(
      Layer.succeed(CurrentTelemetryConfig, config),
      spanAttributes(clockType, true).pipe(
        Layer.provideMerge(Layer.succeed(Tracer.Tracer, directTracer)),
      ),
      Logger.layer([console, directLogger]),
      Layer.sync(Metric.MetricRegistry, () => new Map()),
    );
    const value = yield* effect.pipe(Effect.provide(layer));
    batchFinished = true;
    pending.clear();
    return { value, telemetry: { traces: traces.finish(), logs: logs.finish(), dropped } };
  });

const recordPacker = (prefix: string, suffix: string) => {
  const target: string[] = [];
  let parts: string[] = [];
  const overhead = encoder.encode(prefix + suffix).byteLength;
  let bytes = overhead;
  const flush = () => {
    if (parts.length === 0) return;
    target.push(prefix + parts.join(",") + suffix);
    parts = [];
    bytes = overhead;
  };
  return {
    append(encoded: string, size = encoder.encode(encoded).byteLength): boolean {
      if (size + overhead > payloadBytes || target.length >= 4) return false;
      if (parts.length >= 1000 || bytes + size + (parts.length > 0 ? 1 : 0) > payloadBytes) flush();
      if (target.length >= 4) return false;
      bytes += size + (parts.length > 0 ? 1 : 0);
      parts.push(encoded);
      return true;
    },
    finish(): string[] {
      flush();
      return target;
    },
  };
};

const HexTrace = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u));
const HexSpan = Schema.String.check(Schema.isPattern(/^[a-f0-9]{16}$/u));
const Span = Schema.StructWithRest(Schema.Struct({ traceId: HexTrace, spanId: HexSpan }), [
  Schema.Record(Schema.String, Schema.Json),
]);
const LogRecord = Schema.StructWithRest(
  Schema.Struct({ traceId: Schema.optional(HexTrace), spanId: Schema.optional(HexSpan) }),
  [Schema.Record(Schema.String, Schema.Json)],
);
const TracePayload = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Array(
      Schema.Struct({
        scopeSpans: Schema.Array(
          Schema.Struct({ spans: Schema.Array(Span).check(Schema.isMaxLength(1000)) }),
        ),
      }),
    ),
  }),
);
const LogPayload = Schema.fromJsonString(
  Schema.Struct({
    resourceLogs: Schema.Array(
      Schema.Struct({
        scopeLogs: Schema.Array(
          Schema.Struct({ logRecords: Schema.Array(LogRecord).check(Schema.isMaxLength(1000)) }),
        ),
      }),
    ),
  }),
);

export interface TelemetrySource {
  readonly build?: string | undefined;
  readonly app?: string | undefined;
}

interface Forward {
  readonly batch: TelemetryBatch;
  readonly traceId: string | undefined;
  readonly source: TelemetrySource;
}

export const forwardTelemetry = (
  batch: TelemetryBatch,
  traceId: string | undefined,
  source: TelemetrySource,
  service: "executor-app" | "executor-web" = "executor-app",
) => exportForwards([{ batch, traceId, source }], service);

const exportForwards = (
  forwards: ReadonlyArray<Forward>,
  service: "executor-app" | "executor-web",
) =>
  Effect.gen(function* () {
    const config = yield* CurrentTelemetryConfig;
    if (config === undefined) return;
    const resource = ({ build, app }: TelemetrySource) => ({
      attributes: [
        { key: "service.name", value: { stringValue: service } },
        { key: "service.version", value: { stringValue: config.version } },
        { key: "deployment.environment.name", value: { stringValue: config.environment } },
        ...(build === undefined
          ? []
          : [{ key: "executor.build.id", value: { stringValue: build } }]),
        ...(app === undefined ? [] : [{ key: "executor.app.id", value: { stringValue: app } }]),
      ],
    });
    const client = retryTelemetryExport(yield* HttpClient.HttpClient);
    const dropped = forwards.reduce((total, { batch }) => total + batch.dropped, 0);
    if (dropped > 0) yield* recordExportFailure("app", "capacity", dropped);
    const send = (signal: "traces" | "logs") =>
      Effect.gen(function* () {
        const target = config[signal];
        const sending = forwards.filter(({ batch }) => batch[signal].length > 0);
        if (target === undefined || sending.length === 0) return;
        const data =
          signal === "traces"
            ? {
                resourceSpans: yield* Effect.forEach(sending, ({ batch, traceId, source }) =>
                  Effect.forEach(batch.traces, (body) =>
                    Schema.decodeUnknownEffect(TracePayload)(body),
                  ).pipe(
                    Effect.map((payloads) => ({
                      resource: resource(source),
                      scopeSpans: [
                        {
                          scope: { name: service },
                          spans: payloads
                            .flatMap((payload) => payload.resourceSpans)
                            .flatMap((r) => r.scopeSpans.flatMap((s) => s.spans))
                            .filter((span) => traceId === undefined || span.traceId === traceId)
                            .flatMap((span) => {
                              if (service !== "executor-app") return [span];
                              const kept = appSpan(span);
                              return kept === undefined ? [] : [kept];
                            }),
                        },
                      ],
                    })),
                  ),
                ),
              }
            : {
                resourceLogs: yield* Effect.forEach(sending, ({ batch, traceId, source }) =>
                  Effect.forEach(batch.logs, (body) =>
                    Schema.decodeUnknownEffect(LogPayload)(body),
                  ).pipe(
                    Effect.map((payloads) => ({
                      resource: resource(source),
                      scopeLogs: [
                        {
                          scope: { name: service },
                          logRecords: payloads
                            .flatMap((payload) => payload.resourceLogs)
                            .flatMap((r) => r.scopeLogs.flatMap((s) => s.logRecords))
                            .filter((log) => traceId === undefined || log.traceId === traceId)
                            .map((log) => (service === "executor-app" ? appLog(log) : log)),
                        },
                      ],
                    })),
                  ),
                ),
              };
        yield* client.execute(
          HttpClientRequest.post(target.url).pipe(
            HttpClientRequest.setHeaders(
              target.headers === undefined ? {} : Redacted.value(target.headers),
            ),
            HttpClientRequest.bodyJsonUnsafe(data),
          ),
        );
      });
    const sent = yield* Effect.forEach(
      ["traces", "logs"] as const,
      (signal) => Effect.result(send(signal)),
      { concurrency: "unbounded" },
    );
    yield* Effect.forEach(sent, (result) => Effect.fromResult(result), { discard: true });
  }).pipe(
    Effect.provide(telemetryHttpClient),
    Effect.provideService(Tracer.DisablePropagation, true),
    Effect.timeout("3 seconds"),
  );
