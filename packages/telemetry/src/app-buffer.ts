import { Context, Effect, Schema } from "effect";
import { appLog, appSpan } from "./app-records.ts";
import type { TelemetryConfig } from "./config.ts";
import type { TelemetryBatch, TelemetrySource } from "./relay.ts";

export interface AppBatch {
  readonly batch: TelemetryBatch;
  readonly traceId: string;
  readonly source: TelemetrySource;
}

export const AppTelemetryBuffer = Context.Reference<((batch: AppBatch) => boolean) | undefined>(
  "@executor-js/telemetry/AppTelemetryBuffer",
  { defaultValue: () => undefined },
);

export const batchSize = ({ traces, logs }: TelemetryBatch) =>
  [...traces, ...logs].reduce((total, body) => total + body.length, 0);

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

const service = "executor-app";

const resourceOf = ({ build, app }: TelemetrySource, config: TelemetryConfig) => ({
  attributes: [
    { key: "service.name", value: { stringValue: service } },
    { key: "service.version", value: { stringValue: config.version } },
    { key: "deployment.environment.name", value: { stringValue: config.environment } },
    ...(build === undefined ? [] : [{ key: "executor.build.id", value: { stringValue: build } }]),
    ...(app === undefined ? [] : [{ key: "executor.app.id", value: { stringValue: app } }]),
  ],
});

export const appResourceSpans = ({ batch, traceId, source }: AppBatch, config: TelemetryConfig) =>
  Effect.forEach(batch.traces, (body) => Schema.decodeUnknownEffect(TracePayload)(body)).pipe(
    Effect.map((payloads) => ({
      resource: resourceOf(source, config),
      scopeSpans: [
        {
          scope: { name: service },
          spans: payloads
            .flatMap(({ resourceSpans }) => resourceSpans)
            .flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans))
            .filter((span) => span.traceId === traceId)
            .flatMap((span) => appSpan(span) ?? []),
        },
      ],
    })),
  );

export const appResourceLogs = ({ batch, traceId, source }: AppBatch, config: TelemetryConfig) =>
  Effect.forEach(batch.logs, (body) => Schema.decodeUnknownEffect(LogPayload)(body)).pipe(
    Effect.map((payloads) => ({
      resource: resourceOf(source, config),
      scopeLogs: [
        {
          scope: { name: service },
          logRecords: payloads
            .flatMap(({ resourceLogs }) => resourceLogs)
            .flatMap(({ scopeLogs }) => scopeLogs.flatMap(({ logRecords }) => logRecords))
            .filter((log) => log.traceId === traceId)
            .map(appLog),
        },
      ],
    })),
  );
