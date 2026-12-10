/**
 * `Tracer` and `Logger` that batch to the host's `telemetry` capability.
 * Spans are recorded by Effect's own native tracer and copied out when they end.
 * The host takes what is buffered with each `settle()`, `wake()` and `cleanup()` answer; the
 * runtime sends it to the host itself only once a buffer is half full or has dropped some.
 */
import { Cause, Context, Exit, Fiber, Layer, Logger, Option, Tracer } from "effect";
import { markToolError } from "./defects.ts";
import * as References from "effect/References";
import type { HostTelemetry, LogRecord, SpanRecord, TelemetryBatch } from "../contract.ts";
import { redact, redactDeep } from "./secrets.ts";

const plain = (value: unknown): unknown => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (typeof value === "bigint") return value.toString();
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
};

const record = (map: Iterable<readonly [string, unknown]>) => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of map) out[redact(k)] = redactDeep(plain(v));
  return out;
};

const MAX_ERROR_MESSAGE = 2_000;

/** OpenTelemetry's `error.type` and `exception.message` for a span that failed, so its trace says why. */
const failureAttributes = (exit: Exit.Exit<unknown, unknown>): Record<string, string> => {
  if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return {};
  const failure = Cause.squash(exit.cause);
  const tagged = failure as {
    readonly _tag?: unknown;
    readonly name?: unknown;
    readonly message?: unknown;
  };
  const type =
    typeof tagged?._tag === "string"
      ? tagged._tag
      : typeof tagged?.name === "string"
        ? tagged.name
        : typeof failure;
  const message = typeof tagged?.message === "string" ? tagged.message : String(plain(failure));
  return {
    "error.type": redact(type),
    "exception.message": redact(message).slice(0, MAX_ERROR_MESSAGE),
  };
};

export interface TelemetryBuffer {
  readonly layer: Layer.Layer<never>;
  readonly take: () => TelemetryBatch | undefined;
  /** A log line from the runtime itself (the runner started or closed). */
  readonly note: (message: string, annotations?: Record<string, unknown>) => void;
  /**
   * Send what is buffered to the host once a buffer is half full or anything has been dropped;
   * until then it waits for the host's next `settle()`, `wake()` or `cleanup()` answer.
   */
  readonly relieve: (sink: HostTelemetry | undefined) => Promise<void>;
}

/** At most this many spans, and this many log lines, wait for the host; past it the oldest are dropped and counted: the end of a burst is what usually explains a failure. */
export const MAX_BUFFERED = 2_000;

export const makeTelemetry = (options: { readonly maxBuffered?: number } = {}): TelemetryBuffer => {
  const max = options.maxBuffered ?? MAX_BUFFERED;
  let spans: Array<SpanRecord> = [];
  let logs: Array<LogRecord> = [];
  let dropped = 0;

  const tracer = Tracer.make({
    span(options) {
      const span = Tracer.nativeTracer.span(options);
      const events: Array<SpanRecord["events"][number]> = [];
      const event = span.event.bind(span);
      const end = span.end.bind(span);
      span.event = (name, time, attributes) => {
        events.push({
          name: redact(name),
          time: time.toString(),
          attributes: record(Object.entries(attributes ?? {})),
        });
        event(name, time, attributes);
      };
      span.end = (endTime, exit) => {
        end(endTime, exit);
        if (span.attributes.get("error.type") === "tool_error") markToolError(Fiber.getCurrent());
        if (spans.length >= max) {
          spans.shift();
          dropped += 1;
        }
        const parent = Option.getOrUndefined(span.parent);
        spans.push({
          traceId: span.traceId,
          spanId: span.spanId,
          parentSpanId: parent?.spanId ?? null,
          name: redact(span.name),
          kind: span.kind,
          startTime: options.startTime.toString(),
          endTime: endTime.toString(),
          status: Exit.isSuccess(exit)
            ? "ok"
            : Cause.hasInterruptsOnly(exit.cause)
              ? "interrupted"
              : "error",
          attributes: { ...record(span.attributes), ...failureAttributes(exit) },
          events,
        });
      };
      return span;
    },
  });

  const logger = Logger.make((options) => {
    if (logs.length >= max) {
      logs.shift();
      dropped += 1;
    }
    const span = Option.getOrUndefined(Context.getOption(options.fiber.context, Tracer.ParentSpan));
    const message = Array.isArray(options.message) ? options.message : [options.message];
    logs.push({
      time: options.date.getTime(),
      level: options.logLevel === "All" || options.logLevel === "None" ? "Info" : options.logLevel,
      message: message
        .map((part) => redactDeep(plain(part)))
        .concat(options.cause.reasons.length === 0 ? [] : [redact(Cause.pretty(options.cause))]),
      annotations: record(Object.entries(options.fiber.getRef(References.CurrentLogAnnotations))),
      traceId: span?.traceId ?? null,
      spanId: span?.spanId ?? null,
    });
  });

  const take = () => {
    if (spans.length === 0 && logs.length === 0 && dropped === 0) return undefined;
    const batch = { spans, logs, dropped };
    spans = [];
    logs = [];
    dropped = 0;
    return batch;
  };

  const note = (message: string, annotations: Record<string, unknown> = {}) => {
    if (logs.length >= max) {
      logs.shift();
      dropped += 1;
    }
    logs.push({
      time: Date.now(),
      level: "Info",
      message: [redact(message)],
      annotations: record(Object.entries({ "apps.runtime": true, ...annotations })),
      traceId: null,
      spanId: null,
    });
  };

  return {
    note,
    layer: Layer.mergeAll(
      Layer.succeed(Tracer.Tracer, tracer),
      Logger.layer([logger, Logger.consolePretty()]),
    ),
    take,
    relieve: async (sink) => {
      if (sink === undefined) return;
      if (spans.length < max / 2 && logs.length < max / 2 && dropped === 0) return;
      const batch = take();
      if (batch === undefined) return;
      try {
        await sink.export(batch);
      } catch (cause) {
        const keptSpans = batch.spans.slice(Math.max(0, batch.spans.length - (max - spans.length)));
        const keptLogs = batch.logs.slice(Math.max(0, batch.logs.length - (max - logs.length)));
        spans = [...keptSpans, ...spans];
        logs = [...keptLogs, ...logs];
        dropped +=
          batch.dropped +
          (batch.spans.length - keptSpans.length) +
          (batch.logs.length - keptLogs.length);
        throw cause;
      }
    },
  };
};
