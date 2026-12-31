import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema, Tracer } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { startRecords } from "../testing/prepare-records.ts";
import declarations from "./list-announcements.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const names = Array.from({ length: 40 }, (_, at) => `tool_${at}`);
const kit = Toolkit.make(
  ...names.map((name) =>
    Tool.make(name, { description: `Runs ${name}`, success: Schema.String }).annotate(
      Tool.Readonly,
      true,
    ),
  ),
);
const announcement = "McpServer/Notifications.notifications/tools/list_changed";

const app = Layer.mergeAll(
  McpServer.toolkit(kit).pipe(
    Layer.provide(
      kit.toLayer(Object.fromEntries(names.map((name) => [name, () => Effect.succeed(name)]))),
    ),
  ),
  McpServer.resource({ uri: "note://one", name: "One", content: Effect.succeed("one") }),
  McpServer.prompt({ name: "hello", content: () => Effect.succeed("hello") }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "announcing",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const recorded = (span: Tracer.NativeSpan) => ({
  traceId: span.traceId,
  spanId: span.spanId,
  parentSpanId: span.parent._tag === "Some" ? span.parent.value.spanId : null,
  name: span.name,
  kind: span.kind,
  startTime: String(span.status.startTime),
  endTime: String(span.status.startTime),
  status: "ok" as "ok" | "error",
  attributes: {},
  events: [],
});

const spansOfOneCall = Effect.gen(function* () {
  const made: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      made.push(span);
      return span;
    },
  });
  const web = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(app.pipe(Layer.provide(Layer.succeed(Tracer.Tracer, tracer))), {
        disableLogger: true,
      }),
    ),
    (served) => promise(() => served.dispose()),
  );
  const answer = yield* promise(() =>
    web
      .handler(
        new Request("https://app.test.invalid/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "tool_7",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "tool_7",
              arguments: {},
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
      )
      .then((response) => response.text()),
  );
  expect(answer).toContain("tool_7");
  return made.map(recorded);
});

tests(declarations, {
  "announcements-are-not-recorded": property(
    {},
    () =>
      Effect.gen(function* () {
        const spans = yield* spansOfOneCall;
        const announced = spans.filter((span) => span.name.endsWith("/list_changed"));
        expect(announced.filter((span) => span.name === announcement)).toHaveLength(names.length);
        expect(announced).toHaveLength(names.length + 2);
        const others = spans.filter((span) => !announced.includes(span));
        expect(others.map((span) => span.name)).toContain("tools/call");
        const failed = { ...announced[0]!, traceId: "failed", spanId: "failed", status: "error" };
        const inside = {
          ...announced[0]!,
          traceId: others[0]!.traceId,
          spanId: "inside",
          parentSpanId: others[0]!.spanId,
        };
        const workerd = yield* Effect.acquireRelease(
          promise(() => startRecords()),
          (started) => promise(() => started.stop()),
        );
        const records = <A>(method: string, args: ReadonlyArray<unknown>) =>
          promise(() =>
            workerd.post<{ readonly value: A }>("/records", { method, args }, "announcements"),
          );
        yield* records("ingest", [
          { spans: [...spans, failed, inside], logs: [] },
          { version: null },
        ]);
        const { value } = yield* records<{
          readonly value: { readonly rows: ReadonlyArray<ReadonlyArray<unknown>> };
        }>("query", [
          "SELECT json_extract(span.value, '$.spanId') FROM records_traces, json_each(spans) AS span",
        ]);
        expect(value.value.rows.map(([id]) => id).sort()).toEqual(
          [...others.map((span) => span.spanId), "failed", "inside"].sort(),
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
