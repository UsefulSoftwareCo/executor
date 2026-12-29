import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, ConfigProvider, Effect, Layer, Logger, Schema } from "effect";
import { HttpClient, HttpClientResponse, HttpServerRequest, HttpServerResponse } from "effect/http";
import { telemetryConfig } from "../src/config.ts";
import { requestTiming } from "../src/http.ts";
import { isolateTelemetry } from "../src/isolate.ts";
import { telemetryLayer } from "../src/layer.ts";
import { CurrentTelemetryClient } from "../src/transport.ts";
import declarations from "./request-context.verifies.ts";

const collector = "https://collector.example";
const context = "executor.request.context";

interface LogsBody {
  readonly resourceLogs: ReadonlyArray<{
    readonly scopeLogs: ReadonlyArray<{
      readonly logRecords: ReadonlyArray<{ readonly body: { readonly stringValue: string } }>;
    }>;
  }>;
}

const collect = () => {
  const console: Array<unknown> = [];
  const exports: Array<ReadonlyArray<string>> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      if (request.body._tag !== "Uint8Array") throw new Error("Expected an encoded batch");
      if (new URL(request.url).pathname.endsWith("/logs")) {
        const body = JSON.parse(new TextDecoder().decode(request.body.body)) as LogsBody;
        exports.push(
          body.resourceLogs.flatMap(({ scopeLogs }) =>
            scopeLogs.flatMap(({ logRecords }) => logRecords.map((log) => log.body.stringValue)),
          ),
        );
      }
      return HttpClientResponse.fromWeb(request, new Response("{}"));
    }),
  );
  return {
    console,
    exports,
    logger: Logger.make(({ message }) => {
      console.push(...(Array.isArray(message) ? message : [message]));
    }),
    client: Layer.succeed(CurrentTelemetryClient, client),
  };
};

const request = requestTiming(Effect.succeed(HttpServerResponse.empty())).pipe(
  Effect.withSpan("http.server GET", { kind: "server" }),
  Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(new Request("https://executor.example/mcp")),
  ),
);

const write = (lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => (line === context ? request : Effect.logInfo(line)), {
    discard: true,
  });

const Line = Schema.Literals([context, context, `${context}.lost`, `No ${context}`, "worked"]);

tests(declarations, {
  "isolate-keeps-it-on-the-console": property(
    { lines: Arbitrary.array(Arbitrary.schema(Line), { maxLength: 8 }) },
    ({ lines }) =>
      Effect.gen(function* () {
        const { console, exports, logger, client } = collect();
        const telemetry = yield* isolateTelemetry(
          {
            service: "executor-cloud",
            version: "test",
            environment: "test",
            traces: { url: `${collector}/v1/traces` },
            logs: { url: `${collector}/v1/logs` },
          },
          () => {},
          logger,
        ).pipe(Effect.provide(client));
        yield* write(lines).pipe(Effect.provide(telemetry), Effect.scoped);
        const others = lines.filter((line) => line !== context);
        expect(console).toEqual(lines);
        expect(exports).toEqual(others.length === 0 ? [] : [others]);
      }),
  ),
  "process-exports-it": property(
    { lines: Arbitrary.array(Arbitrary.schema(Line), { minLength: 1, maxLength: 8 }) },
    ({ lines }) =>
      Effect.gen(function* () {
        const { console, exports, logger, client } = collect();
        const config = yield* telemetryConfig("executor-self-host").pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnv({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: `${collector}/otlp` } }),
          ),
        );
        yield* write(lines).pipe(
          Effect.provide(telemetryLayer(config, "process", logger).pipe(Layer.provide(client))),
          Effect.scoped,
        );
        expect(console).toEqual(lines);
        expect(exports.flat()).toEqual(lines);
      }),
  ),
});
