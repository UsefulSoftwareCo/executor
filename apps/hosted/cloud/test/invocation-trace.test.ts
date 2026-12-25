import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { requestTiming } from "@executor-js/telemetry/http";
import { isolateTelemetry } from "@executor-js/telemetry/isolate";
import { CurrentTelemetryClient } from "@executor-js/telemetry/transport";
import { Console, Effect, Layer, Option, Schema, Tracer } from "effect";
import { HttpClient, HttpClientResponse, HttpServerRequest, HttpServerResponse } from "effect/http";
import { invocationSummary } from "../src/implementation/invocation-summary.ts";
import declarations from "./invocation-trace.verifies.ts";

const TraceId = Schema.String.check(Schema.isPattern(/^[1-9a-f]{32}$/u));

const collector = Layer.succeed(
  CurrentTelemetryClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}"))),
  ),
);

tests(declarations, {
  "console-names-the-trace": property(
    { traceId: TraceId, sampled: Schema.Boolean, otherLines: Schema.Boolean },
    ({ traceId, sampled, otherLines }) =>
      Effect.gen(function* () {
        const logs: Array<{ readonly message: ReadonlyArray<unknown> }> = [];
        const telemetry = yield* isolateTelemetry(
          {
            service: "executor-cloud",
            version: "test",
            environment: "test",
            traces: { url: "https://collector.example/v1/traces" },
            logs: { url: "https://collector.example/v1/logs" },
          },
          () => {},
        ).pipe(Effect.provide(collector));
        const other = otherLines ? Effect.logInfo("worked") : Effect.void;
        const span = yield* other.pipe(
          Effect.andThen(requestTiming(Effect.succeed(HttpServerResponse.empty()))),
          Effect.andThen(other),
          Effect.andThen(Effect.currentSpan),
          Effect.withSpan("http.server GET", {
            kind: "server",
            parent: Tracer.externalSpan({ traceId, spanId: "b".repeat(16), sampled }),
          }),
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request("https://executor.example/mcp")),
          ),
          Effect.provide(telemetry),
          Effect.scoped,
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            error: (...message) => void logs.push({ message }),
          }),
        );
        expect(
          yield* invocationSummary(Option.none(), {
            scriptName: "probe",
            eventTimestamp: null,
            cpuTime: 0,
            wallTime: 0,
            outcome: "ok",
            event: {},
            truncated: false,
            logs,
          }),
        ).toMatchObject({
          "executor.trace_id": traceId,
          "executor.span_id": span.spanId,
          "executor.trace_sampled": true,
          "executor.context_source": "server",
        });
      }),
  ),
});
