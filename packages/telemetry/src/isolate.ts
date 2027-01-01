import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Logger,
  Metric,
  Option,
  Redacted,
  References,
  Schema,
  Scope,
} from "effect";
import { HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  OtlpExporter,
  OtlpLogger,
  OtlpMetrics,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";
import { CurrentTelemetryConfig, TelemetryConfig, TelemetryTarget } from "./config.ts";
import { recordExportFailure } from "./measurements.ts";
import {
  type AppBatch,
  AppTelemetryBuffer,
  appResourceLogs,
  appResourceSpans,
  batchSize,
} from "./app-buffer.ts";
import { withoutIdleSpans } from "./idle-spans.ts";
import { securityAuditLogs } from "./security-audit.ts";
import { spanAttributes } from "./span-attributes.ts";
import { retryTelemetryExport, telemetryHttpClient } from "./transport.ts";

type ResourceSpans = OtlpTracer.TraceData["resourceSpans"][number];
type ResourceLogs = OtlpLogger.LogsData["resourceLogs"][number];
type ResourceMetrics = OtlpMetrics.MetricsData["resourceMetrics"][number];

const appBufferBytes = 8 * 1_048_576;
const appSendWait = Duration.seconds(30);

interface Lost {
  readonly signal: "traces" | "logs" | "metrics" | "app";
  readonly records: number;
}

interface Pending {
  traces: Array<ResourceSpans>;
  logs: Array<ResourceLogs>;
  metrics: Array<ResourceMetrics>;
}

export const IsolateTelemetryConfig = Schema.Struct({
  ...TelemetryConfig.fields,
  audit: Schema.optional(TelemetryTarget),
});
export type IsolateTelemetryConfig = typeof IsolateTelemetryConfig.Type;

const closeWait = Duration.seconds(1);

const flushDelay = Duration.seconds(1);
const staleAfter = Duration.seconds(5);

const counted = { flushes: 0 };
export const isolateTelemetryFlushes = () => counted.flushes;

const buffering = (pending: Pending, onBuffered: () => void) =>
  Layer.mergeAll(
    Layer.succeed(OtlpSerialization.OtlpSerialization, {
      traces: (data) => {
        pending.traces.push(...data.resourceSpans);
        return HttpBody.empty;
      },
      logs: (data) => {
        pending.logs.push(...data.resourceLogs);
        return HttpBody.empty;
      },
      metrics: (data) => {
        pending.metrics.push(...data.resourceMetrics);
        if (data.resourceMetrics.some(measured)) onBuffered();
        return HttpBody.empty;
      },
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 }))),
      ),
    ),
  );

const exporterNames = { traces: "OtlpTracer", logs: "OtlpLogger", metrics: "OtlpMetrics" };

const spanCount = (
  batch: ReadonlyArray<{
    readonly scopeSpans: ReadonlyArray<{ readonly spans: ReadonlyArray<unknown> }>;
  }>,
) => batch.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans }) => spans)).length;

const logCount = (
  batch: ReadonlyArray<{
    readonly scopeLogs: ReadonlyArray<{ readonly logRecords?: ReadonlyArray<unknown> | undefined }>;
  }>,
) => batch.flatMap(({ scopeLogs }) => scopeLogs.flatMap((s) => s.logRecords ?? [])).length;

const RefusedAudit = Schema.Struct({
  partialSuccess: Schema.Struct({
    rejectedLogRecords: Schema.Union([Schema.Number, Schema.NumberFromString]),
  }),
});

const recordAuditLoss = (
  reason: "transport" | "partial-success",
  records: number,
  httpStatus: number,
) =>
  Effect.logWarning("Telemetry export failed").pipe(
    Effect.annotateLogs({
      "executor.telemetry.signal": "audit",
      "executor.telemetry.failure": reason,
      "executor.telemetry.rejected_records": records,
      "executor.telemetry.http_status": httpStatus,
    }),
  );

const requestContext = "executor.request.context";

const withoutRequestContext = (batch: ReadonlyArray<ResourceLogs>): Array<ResourceLogs> =>
  batch
    .map((resource) => ({
      ...resource,
      scopeLogs: resource.scopeLogs.map((scope) => ({
        ...scope,
        logRecords: (scope.logRecords ?? []).filter(
          ({ body }) => body?.stringValue !== requestContext,
        ),
      })),
    }))
    .filter((resource) => logCount([resource]) > 0);

const measured = (batch: ResourceMetrics) =>
  batch.scopeMetrics.some((scope) => scope.metrics.length > 0);

const buffered = (signal: string) => `https://buffer.invalid/v1/${signal}`;

export const isolateTelemetry = (
  config: IsolateTelemetryConfig,
  keepAlive: (work: Promise<unknown>) => void,
  logger: Logger.Logger<unknown, void> = Logger.withConsoleError(Logger.formatJson),
) =>
  Effect.gen(function* () {
    const pending: Pending = { traces: [], logs: [], metrics: [] };
    const apps: Array<AppBatch> = [];
    let appBytes = 0;
    let appSends: Array<{ readonly at: number; readonly size: number }> = [];
    const lost: Array<Lost> = [];
    const clock = yield* Clock.Clock;
    let dirty = false;
    let armed: { readonly at: number } | undefined;
    let arm = () => {};
    const onBuffered = () => {
      dirty = true;
      if (
        armed === undefined ||
        clock.currentTimeMillisUnsafe() - armed.at > Duration.toMillis(staleAfter)
      )
        arm();
    };
    const resource = {
      serviceName: config.service,
      serviceVersion: config.version,
      attributes: { "deployment.environment.name": config.environment },
    };
    const console = Logger.layer([logger]);
    const buffers = buffering(pending, onBuffered);
    const exporter = (signal: string) => ({
      url: buffered(signal),
      resource,
      exportInterval: Duration.infinity,
    });
    const isolate = yield* Layer.buildWithScope(
      Layer.mergeAll(
        Layer.succeed(CurrentTelemetryConfig, config),
        Layer.succeed(AppTelemetryBuffer, (batch) => {
          const size = batchSize(batch.batch);
          if (size === 0) return true;
          const now = clock.currentTimeMillisUnsafe();
          // external: Cloudflare can end the event that started a send before the send settles.
          appSends = appSends.filter(({ at }) => now - at < Duration.toMillis(appSendWait));
          const sending = appSends.reduce((total, send) => total + send.size, 0);
          if (appBytes + sending + size > appBufferBytes) return false;
          appBytes += size;
          apps.push(batch);
          onBuffered();
          return true;
        }),
        config.traces === undefined
          ? Layer.empty
          : spanAttributes(config.clock, true, onBuffered).pipe(
              Layer.provideMerge(OtlpTracer.layer(exporter("traces"))),
            ),
        config.logs === undefined
          ? console
          : Logger.layer([Logger.make(onBuffered)], { mergeWithExisting: true }).pipe(
              Layer.provideMerge(
                OtlpLogger.layer({ ...exporter("logs"), mergeWithExisting: true }).pipe(
                  Layer.provideMerge(console),
                ),
              ),
            ),
      ).pipe(
        Layer.provideMerge(OtlpExporter.layerFlusher),
        Layer.provide(buffers),
        Layer.provide(console),
      ),
      Scope.makeUnsafe(),
    );
    const flusher = Context.get(isolate, OtlpExporter.Flusher);

    const json = yield* OtlpSerialization.OtlpSerialization.pipe(
      Effect.provide(OtlpSerialization.layerJson),
    );
    const metricsEncoding =
      config.metricsProtocol === "http/json"
        ? json
        : yield* OtlpSerialization.OtlpSerialization.pipe(
            Effect.provide(OtlpSerialization.layerProtobuf),
          );
    const client = (yield* HttpClient.HttpClient.pipe(Effect.provide(telemetryHttpClient))).pipe(
      HttpClient.transformResponse(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      ),
      retryTelemetryExport,
    );
    const post = (
      signal: "traces" | "logs" | "metrics",
      records: number,
      body: () => HttpBody.HttpBody,
    ) => {
      const target = config[signal];
      return target === undefined || records === 0
        ? Effect.void
        : client
            .execute(
              HttpClientRequest.post(target.url).pipe(
                HttpClientRequest.setHeaders({
                  ...(target.headers === undefined ? {} : Redacted.value(target.headers)),
                  "user-agent": `effect-opentelemetry-${exporterNames[signal]}/0.0.0`,
                }),
                HttpClientRequest.setBody(body()),
              ),
            )
            .pipe(
              Effect.catch(() => Effect.sync(() => lost.push({ signal, records }))),
              Effect.asVoid,
            );
    };

    const postAudit = (target: TelemetryTarget | undefined, batch: ReadonlyArray<ResourceLogs>) => {
      const records = logCount(batch);
      if (target === undefined || records === 0) return Effect.void;
      return client
        .execute(
          HttpClientRequest.post(target.url).pipe(
            HttpClientRequest.setHeaders(
              target.headers === undefined ? {} : Redacted.value(target.headers),
            ),
            HttpClientRequest.setBody(json.logs({ resourceLogs: [...batch] })),
          ),
        )
        .pipe(
          Effect.flatMap((response) => Effect.option(response.json)),
          Effect.provideService(References.MinimumLogLevel, "None"),
          Effect.flatMap((answer) => {
            const refused = Option.flatMap(answer, Schema.decodeUnknownOption(RefusedAudit));
            return Option.isNone(refused) || refused.value.partialSuccess.rejectedLogRecords === 0
              ? Effect.void
              : recordAuditLoss(
                  "partial-success",
                  refused.value.partialSuccess.rejectedLogRecords,
                  200,
                );
          }),
          Effect.catch((error) =>
            recordAuditLoss("transport", records, error.response?.status ?? 0),
          ),
          Effect.provide(isolate),
        );
    };

    const reportLost = Effect.suspend(() =>
      Effect.forEach(
        lost.splice(0),
        ({ signal, records }) =>
          signal === "app"
            ? recordExportFailure("app", "relay", records)
            : recordExportFailure(`/${signal}`, "transport", records),
        { discard: true },
      ),
    ).pipe(Effect.provide(isolate));

    const appRecords = <A, E>(
      batches: ReadonlyArray<AppBatch>,
      records: (batch: AppBatch, config: TelemetryConfig) => Effect.Effect<A, E>,
    ) =>
      Effect.forEach(batches, (batch) =>
        records(batch, config).pipe(
          Effect.map((resource): Array<A> => [resource]),
          Effect.catch(() =>
            Effect.sync((): Array<A> => {
              lost.push({ signal: "app", records: 0 });
              return [];
            }),
          ),
        ),
      ).pipe(Effect.map((all) => all.flat()));

    const flush = Effect.uninterruptible(
      Effect.gen(function* () {
        counted.flushes += 1;
        yield* reportLost;
        dirty = false;
        yield* flusher.flush;
        const traces = withoutIdleSpans(pending.traces.splice(0));
        const logs = withoutRequestContext(pending.logs.splice(0));
        const metrics = pending.metrics.splice(0).filter(measured);
        const batches = apps.splice(0);
        const send = { at: clock.currentTimeMillisUnsafe(), size: appBytes };
        appBytes = 0;
        if (send.size > 0) appSends.push(send);
        yield* Effect.all(
          [
            post("traces", spanCount(traces), () => json.traces({ resourceSpans: traces })),
            post("logs", logCount(logs), () => json.logs({ resourceLogs: logs })),
            postAudit(config.audit, securityAuditLogs(logs)),
            post("metrics", metrics.length, () =>
              metricsEncoding.metrics({ resourceMetrics: metrics }),
            ),
            Effect.all(
              [
                Effect.flatMap(appRecords(batches, appResourceSpans), (resourceSpans) =>
                  post("traces", spanCount(resourceSpans), () =>
                    HttpBody.jsonUnsafe({ resourceSpans }),
                  ),
                ),
                Effect.flatMap(appRecords(batches, appResourceLogs), (resourceLogs) =>
                  post("logs", logCount(resourceLogs), () => HttpBody.jsonUnsafe({ resourceLogs })),
                ),
              ],
              { concurrency: "unbounded", discard: true },
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  appSends = appSends.filter((other) => other !== send);
                }),
              ),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        );
      }),
    ).pipe(Effect.withTracerEnabled(false));

    arm = () => {
      const timer = { at: clock.currentTimeMillisUnsafe() };
      armed = timer;
      keepAlive(
        Effect.runPromise(
          Effect.sleep(flushDelay).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                if (armed === timer) armed = undefined;
                return dirty ? flush : Effect.void;
              }),
            ),
          ),
        ),
      );
    };

    const flushing = Layer.effectDiscard(
      Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const flushed = yield* Deferred.make<void>();
          keepAlive(
            Effect.runPromise(flush.pipe(Effect.ensuring(Deferred.succeed(flushed, undefined)))),
          );
          yield* Deferred.await(flushed).pipe(Effect.timeoutOption(closeWait));
        }),
      ),
    );
    return Layer.mergeAll(
      Layer.succeedContext(isolate),
      config.metrics === undefined
        ? Layer.empty
        : OtlpMetrics.layer({
            url: buffered("metrics"),
            resource,
            exportInterval: "30 seconds",
            temporality: "delta",
          }).pipe(Layer.provide(buffers)),
    ).pipe(
      Layer.provideMerge(flushing),
      Layer.provideMerge(Layer.sync(Metric.MetricRegistry, () => new Map())),
    );
  });
