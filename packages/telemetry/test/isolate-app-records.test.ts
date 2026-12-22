import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { makeAppTelemetryForwarder } from "../src/app-forwarder.ts";
import { isolateTelemetry } from "../src/isolate.ts";

import { CurrentTelemetryClient } from "../src/transport.ts";
import declarations from "./isolate-app-records.verifies.ts";

interface Attribute {
  readonly key: string;
  readonly value: { readonly stringValue?: string; readonly intValue?: number };
}
interface Body {
  readonly resourceSpans?: ReadonlyArray<{
    readonly scopeSpans: ReadonlyArray<{
      readonly spans: ReadonlyArray<{ readonly spanId: string }>;
    }>;
  }>;
  readonly resourceLogs?: ReadonlyArray<{
    readonly scopeLogs: ReadonlyArray<{
      readonly logRecords: ReadonlyArray<{
        readonly body: { readonly stringValue?: string };
        readonly attributes: ReadonlyArray<Attribute>;
      }>;
    }>;
  }>;
}

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const traceId = "a".repeat(32);
const spanId = (call: number, span: number) =>
  (call * 100 + span + 1).toString(16).padStart(16, "0");

const batchOf = (call: number, spans: number) => ({
  traces: [
    JSON.stringify({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: Array.from({ length: spans }, (_, span) => ({
                traceId,
                spanId: spanId(call, span),
                name: "app.dispatch",
                startTimeUnixNano: "1000",
                endTimeUnixNano: "2000",
              })),
            },
          ],
        },
      ],
    }),
  ],
  logs: [],
  dropped: 0,
});

const isolate = (busy: () => boolean) =>
  Effect.gen(function* () {
    const attempts: Array<string> = [];
    const accepted: Array<Body> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag !== "Uint8Array") throw new Error("Expected an encoded batch");
        const signal = new URL(request.url).pathname;
        attempts.push(signal);
        if (signal.endsWith("/traces") && busy())
          return HttpClientResponse.fromWeb(
            request,
            new Response(null, { status: 503, headers: { "retry-after": "0" } }),
          );
        accepted.push(JSON.parse(new TextDecoder().decode(request.body.body)) as Body);
        return HttpClientResponse.fromWeb(request, new Response("{}"));
      }),
    );
    const telemetry = yield* isolateTelemetry(
      {
        service: "executor-cloud",
        version: "test",
        environment: "test",
        traces: { url: "https://collector.example/v1/traces" },
        logs: { url: "https://collector.example/v1/logs" },
      },
      () => {},
    ).pipe(Effect.provide(Layer.succeed(CurrentTelemetryClient, client)));
    const request = (calls: ReadonlyArray<number>, from = 0) =>
      Effect.scoped(
        Effect.gen(function* () {
          const forward = yield* makeAppTelemetryForwarder;
          for (const [call, spans] of calls.entries())
            yield* forward(batchOf(from + call, spans), traceId, {});
        }),
      ).pipe(Effect.provide(telemetry));
    return { attempts, accepted, request };
  });

const spanIds = (bodies: ReadonlyArray<Body>) =>
  bodies.flatMap((body) =>
    (body.resourceSpans ?? []).flatMap(({ scopeSpans }) =>
      scopeSpans.flatMap(({ spans }) => spans.map((span) => span.spanId)),
    ),
  );

const failures = (bodies: ReadonlyArray<Body>) =>
  bodies.flatMap((body) =>
    (body.resourceLogs ?? []).flatMap(({ scopeLogs }) =>
      scopeLogs.flatMap(({ logRecords }) =>
        logRecords
          .filter((log) => log.body.stringValue === "Telemetry export failed")
          .map((log) =>
            Object.fromEntries(
              log.attributes.map(({ key, value }) => [key, Object.values(value)[0]]),
            ),
          ),
      ),
    ),
  );

const calls = Arbitrary.array(between(1, 5), { minLength: 1, maxLength: 20 });

tests(declarations, {
  "apps-share-one-export": property({ calls, refusals: between(0, 3) }, ({ calls, refusals }) =>
    Effect.gen(function* () {
      let left = refusals;
      const { attempts, accepted, request } = yield* isolate(() => left-- > 0);
      yield* request(calls);
      expect(spanIds(accepted).toSorted()).toEqual(
        calls
          .flatMap((spans, call) => Array.from({ length: spans }, (_, span) => spanId(call, span)))
          .toSorted(),
      );
      expect(attempts.filter((path) => path.endsWith("/traces")).length).toBe(refusals + 1);
      expect(failures(accepted)).toEqual([]);
    }),
  ),
  "lost-export-recorded": property({ calls }, ({ calls }) =>
    Effect.gen(function* () {
      let down = true;
      const { accepted, request } = yield* isolate(() => down);
      yield* request(calls);
      expect(accepted).toEqual([]);
      down = false;
      yield* request([1], 50);
      expect(spanIds(accepted)).toEqual([spanId(50, 0)]);
      expect(failures(accepted)).toMatchObject([
        {
          "executor.telemetry.signal": "traces",
          "executor.telemetry.rejected_records": calls.reduce((total, spans) => total + spans, 0),
        },
      ]);
    }),
  ),
});
