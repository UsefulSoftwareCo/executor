import { expect } from "@effect/vitest";
import { property, requireSession, tests } from "@executor-js/lab";
import { Arbitrary, Clock, Effect, Exit, Schema, Tracer } from "effect";
import { appSpan } from "../src/app-records.ts";
import { invocationFetch } from "../src/context.ts";
import { collectTelemetry } from "../src/relay.ts";
import declarations from "./app-traces.verifies.ts";

type ExportedSpan = Parameters<typeof appSpan>[0] & {
  readonly parentSpanId?: string;
  readonly name: string;
  readonly kind?: number;
  readonly status: { readonly code: number };
};

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const exported = (traces: ReadonlyArray<string>): ReadonlyArray<ExportedSpan> =>
  traces.flatMap((body) =>
    (
      JSON.parse(body) as {
        readonly resourceSpans: ReadonlyArray<{
          readonly scopeSpans: ReadonlyArray<{ readonly spans: ReadonlyArray<ExportedSpan> }>;
        }>;
      }
    ).resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)),
  );

const upstream = "https://service.example";

const remote = Tracer.externalSpan({
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
});

const tree = Arbitrary.array(
  Arbitrary.all({
    pick: between(0, 7),
    end: between(0, 9),
  }),
  { maxLength: 8 },
).pipe(
  Arbitrary.map((nodes) =>
    nodes.map(({ pick, end }, index) => ({ parent: (pick % (index + 1)) - 1, end })),
  ),
);

tests(declarations, {
  "http-client-spans-named-by-method": property(
    {
      method: choose(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]),
      status: choose([200, 204, 301, 404, 405, 429, 500, 503]),
    },
    ({ method, status }) =>
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            requireSession().egress.standIn(upstream, () => new Response(null, { status })),
          ),
          (remove) => Effect.sync(remove),
        );
        const { telemetry } = yield* collectTelemetry(
          Effect.gen(function* () {
            const fetch = yield* invocationFetch(new AbortController().signal);
            yield* Effect.promise(() => fetch(`${upstream}/items`, { method }));
          }).pipe(Effect.withSpan("app.dispatch")),
        );
        const spans = exported(telemetry.traces);
        const clients = spans.filter((span) => span.kind === 3);
        expect(clients.map((span) => span.name)).toEqual([`http.client ${method}`]);
        expect(clients[0]!.status.code).toBe(status >= 400 ? 2 : 0);
        for (const span of spans) expect(appSpan(span)?.name).toBe(span.name);
      }),
  ),
  "batch-carries-every-parent": property(
    { nodes: tree, reply: between(0, 10), oversized: between(-1, 15) },
    ({ nodes, reply, oversized }) =>
      Effect.gen(function* () {
        const started: Tracer.Span[] = [];
        const ending = nodes
          .map(({ end }, index) => ({ end, index }))
          .toSorted((a, b) => a.end - b.end);
        const { telemetry } = yield* collectTelemetry(
          Effect.gen(function* () {
            for (const { parent } of nodes)
              started.push(
                yield* Effect.makeSpan(`span-${started.length}`, {
                  parent: parent === -1 ? undefined : started[parent],
                }),
              );
            started[oversized]?.attribute("detail", "é".repeat(132_000));
            for (const { end, index } of ending)
              if (end < reply) started[index]!.end(yield* Clock.currentTimeNanos, Exit.void);
          }).pipe(Effect.withSpan("app.dispatch", { parent: remote })),
        );
        for (const { end, index } of ending)
          if (end >= reply) started[index]!.end(yield* Clock.currentTimeNanos, Exit.void);
        const carried = (index: number): boolean =>
          index === -1 ||
          (index !== oversized && nodes[index]!.end < reply && carried(nodes[index]!.parent));
        const dropped = (index: number): boolean =>
          index !== -1 &&
          nodes[index]!.end < reply &&
          (index === oversized || dropped(nodes[index]!.parent));
        const spans = exported(telemetry.traces);
        const root = spans.find((span) => span.name === "app.dispatch");
        expect(root?.parentSpanId).toBe(remote.spanId);
        expect(spans.map((span) => span.name).toSorted()).toEqual(
          [
            "app.dispatch",
            ...nodes.flatMap((_, index) => (carried(index) ? [`span-${index}`] : [])),
          ].toSorted(),
        );
        for (const [index, { parent }] of nodes.entries()) {
          if (!carried(index)) continue;
          const span = spans.find((span) => span.spanId === started[index]!.spanId);
          expect(span?.parentSpanId).toBe(parent === -1 ? root?.spanId : started[parent]!.spanId);
        }
        expect(telemetry.dropped).toBe(nodes.filter((_, index) => dropped(index)).length);
      }),
    {
      regressions: {
        "unfinished-refresh": {
          nodes: [
            { parent: -1, end: 3 },
            { parent: 0, end: 2 },
            { parent: 1, end: 1 },
            { parent: -1, end: 1 },
          ],
          reply: 3,
          oversized: -1,
        },
        "oversized-parent": {
          nodes: [
            { parent: -1, end: 2 },
            { parent: 0, end: 1 },
            { parent: 0, end: 3 },
            { parent: -1, end: 4 },
          ],
          reply: 5,
          oversized: 0,
        },
      },
    },
  ),
});
