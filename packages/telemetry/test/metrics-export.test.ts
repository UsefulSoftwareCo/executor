import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConfigProvider, Effect, Layer, Logger, Metric, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { telemetryConfig } from "../src/config.ts";
import { isolateTelemetry } from "../src/isolate.ts";
import { telemetryLayer } from "../src/layer.ts";
import { CurrentTelemetryClient } from "../src/transport.ts";
import declarations from "./metrics-export.verifies.ts";

const collector = "https://collector.example";
const metric = "executor.test.updates";
const silent = Logger.make(() => {});

const collect = () => {
  const requests: Array<{ readonly url: string; readonly body: string }> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      if (request.body._tag !== "Uint8Array") throw new Error("Expected an encoded batch");
      requests.push({ url: request.url, body: new TextDecoder().decode(request.body.body) });
      return HttpClientResponse.fromWeb(request, new Response("{}"));
    }),
  );
  return { requests, client: Layer.succeed(CurrentTelemetryClient, client) };
};

const work = (updates: number) =>
  Effect.gen(function* () {
    yield* Metric.update(Metric.counter(metric, { incremental: true }), updates);
    yield* Effect.logInfo("worked");
  }).pipe(Effect.withSpan("work"));

const Updates = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }));

tests(declarations, {
  "isolate-metrics-need-a-target": property(
    { updates: Updates, targeted: Schema.Boolean },
    ({ updates, targeted }) =>
      Effect.gen(function* () {
        const { requests, client } = collect();
        const telemetry = yield* isolateTelemetry(
          {
            service: "executor-cloud",
            version: "test",
            environment: "test",
            traces: { url: `${collector}/v1/traces` },
            logs: { url: `${collector}/v1/logs` },
            ...(targeted ? { metrics: { url: `${collector}/v1/metrics` } } : {}),
          },
          () => {},
          silent,
        ).pipe(Effect.provide(client));
        yield* work(updates).pipe(Effect.provide(telemetry), Effect.scoped);
        const metrics = targeted ? [`${collector}/v1/metrics`] : [];
        expect(requests.map(({ url }) => url).toSorted()).toEqual([
          `${collector}/v1/logs`,
          ...metrics,
          `${collector}/v1/traces`,
        ]);
        expect(requests.filter(({ body }) => body.includes(metric)).map(({ url }) => url)).toEqual(
          metrics,
        );
      }),
  ),
  "otlp-endpoint-exports-metrics": property(
    { updates: Updates, protocol: Schema.Literals(["unset", "http/json", "http/protobuf"]) },
    ({ updates, protocol }) =>
      Effect.gen(function* () {
        const { requests, client } = collect();
        const config = yield* telemetryConfig("executor-self-host").pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnv({
              env: {
                OTEL_EXPORTER_OTLP_ENDPOINT: `${collector}/otlp`,
                ...(protocol === "unset" ? {} : { OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: protocol }),
              },
            }),
          ),
        );
        yield* work(updates).pipe(
          Effect.provide(telemetryLayer(config, "process", silent).pipe(Layer.provide(client))),
          Effect.scoped,
        );
        expect(new Set(requests.map(({ url }) => url))).toEqual(
          new Set(["traces", "logs", "metrics"].map((signal) => `${collector}/otlp/v1/${signal}`)),
        );
        expect(requests.filter(({ body }) => body.includes(metric)).map(({ url }) => url)).toEqual([
          `${collector}/otlp/v1/metrics`,
        ]);
      }),
  ),
});
