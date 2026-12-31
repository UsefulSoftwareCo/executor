import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Context, Effect, Exit, Layer, Option, Schema, Tracer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { idleSpanNames } from "../src/idle-spans.ts";
import { isolateTelemetry } from "../src/isolate.ts";
import { CurrentTelemetryClient } from "../src/transport.ts";
import declarations from "./idle-spans.verifies.ts";

interface Sent {
  readonly spanId: string;
  readonly parentSpanId?: string;
}

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const names = [...idleSpanNames];

const node = Arbitrary.all({
  pick: between(0, 11),
  name: choose([...names, ...names, "sql.execute", "auth.authenticate", "mcp.tool.call"]),
  nanos: choose([0, 0, 0, 0, 1_000_000, 2_000_000_000]),
  kind: choose<Tracer.SpanKind>(["internal", "internal", "internal", "client", "server"]),
  detail: choose(["none", "none", "none", "failed", "interrupted", "event", "link", "refused"]),
});

const collector = "https://collector.example/v1/traces";

const exported = (record: (tracer: Tracer.Tracer) => void) =>
  Effect.gen(function* () {
    const sent: Array<Sent> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag !== "Uint8Array") throw new Error("Expected an encoded batch");
        const body = JSON.parse(new TextDecoder().decode(request.body.body)) as {
          readonly resourceSpans: ReadonlyArray<{
            readonly scopeSpans: ReadonlyArray<{ readonly spans: ReadonlyArray<Sent> }>;
          }>;
        };
        for (const resource of body.resourceSpans)
          for (const scope of resource.scopeSpans) sent.push(...scope.spans);
        return HttpClientResponse.fromWeb(request, new Response("{}"));
      }),
    );
    const layer = Layer.unwrap(
      isolateTelemetry(
        {
          service: "executor-cloud",
          version: "test",
          environment: "test",
          traces: { url: collector },
        },
        () => {},
      ),
    ).pipe(Layer.provide(Layer.succeed(CurrentTelemetryClient, client)));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(layer);
        record(Context.get(context, Tracer.Tracer));
      }),
    );
    return sent;
  });

tests(declarations, {
  "only-idle-spans-left-out": property(
    { nodes: Arbitrary.array(node, { maxLength: 12 }) },
    ({ nodes }) =>
      Effect.gen(function* () {
        const root = Tracer.externalSpan({ traceId: "a".repeat(32), spanId: "b".repeat(16) });
        const spans: Array<Tracer.Span> = [];
        const parentOf = (index: number) => (nodes[index]!.pick % (index + 1)) - 1;
        const sent = yield* exported((tracer) => {
          nodes.forEach(({ name, kind, detail }, index) => {
            const span = tracer.span({
              name,
              kind,
              parent: Option.some(spans[parentOf(index)] ?? root),
              annotations: Context.empty(),
              links: detail === "link" ? [{ span: root, attributes: {} }] : [],
              startTime: 1_000n,
              sampled: true,
              root: false,
            });
            if (detail === "event") span.event("noted", 1_000n);
            if (detail === "refused") span.attribute("executor.runner.refused", "busy");
            spans.push(span);
          });
          for (let index = nodes.length - 1; index >= 0; index--) {
            const { nanos, detail } = nodes[index]!;
            spans[index]!.end(
              1_000n + BigInt(nanos),
              detail === "failed"
                ? Exit.fail(new Error("refused"))
                : detail === "interrupted"
                  ? Exit.interrupt(1)
                  : Exit.void,
            );
          }
        });

        const kept = nodes.map(
          ({ name, kind, nanos, detail }) =>
            !(idleSpanNames.has(name) && kind === "internal" && nanos === 0 && detail === "none"),
        );
        const nearest = (index: number): string => {
          const parent = parentOf(index);
          if (parent < 0) return root.spanId;
          return kept[parent] ? spans[parent]!.spanId : nearest(parent);
        };
        const expected = spans.flatMap((span, index) =>
          kept[index] ? [[span.spanId, nearest(index)]] : [],
        );
        expect(sent.map((span) => [span.spanId, span.parentSpanId]).toSorted()).toEqual(
          expected.toSorted(),
        );
      }),
  ),
});
