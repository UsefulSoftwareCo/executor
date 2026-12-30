import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { AppId, OwnerId, ToolName } from "@executor-js/sdk/core";
import { ToolCallId } from "@executor-js/sdk/tool-call-log";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Logger,
  LogLevel,
  Metric,
  References,
  Schema,
  Tracer,
} from "effect";
import { OrganizationId } from "../src/contracts/organization.ts";
import {
  makeToolCallLogBatch,
  queueToolCall,
  type QueuedToolCall,
  reportedToolCallLog,
  ToolCallLogTimedOut,
  toolCallLogInsertRows,
} from "../src/implementation/tool-call-log.ts";
import declarations from "./tool-call-log-batch.verifies.ts";

const organization = OrganizationId.make("org_lab");
const owner = OwnerId.make("own_lab");

const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
const callId = (index: number) => {
  let suffix = "";
  for (let rest = index, place = 0; place < 14; place++, rest = Math.floor(rest / 32))
    suffix = (alphabet[rest % 32] ?? "0") + suffix;
  return ToolCallId.make(`call_${suffix}`);
};

const queuedCall = (index: number) =>
  Effect.map(Deferred.make<ToolCallId | undefined>(), (stored): QueuedToolCall => ({
    row: {
      id: callId(index),
      caller: { source: "agent", sourceId: "grant_lab", execution: "run_lab" },
      app: AppId.make("app_lab"),
      tool: ToolName.make("double"),
      details: {},
      ending: { status: "succeeded" },
      startedAt: index,
      durationMs: 1,
      traceId: undefined,
    },
    organization,
    owner,
    user: "user_lab",
    stored,
  }));

const droppedRows = (reason: string) =>
  Effect.map(Metric.snapshot, (metrics) =>
    metrics
      .filter(
        (metric) =>
          metric.id === "executor.tool_call_log.dropped_rows" &&
          metric.attributes?.["reason"] === reason,
      )
      .reduce(
        (total, metric) =>
          total + (metric.type === "Counter" ? Number(metric.state.count) : Number.NaN),
        0,
      ),
  );

const failedWrites = (reason: string) =>
  Effect.map(Metric.snapshot, (metrics) =>
    metrics
      .filter(
        (metric) =>
          metric.id === "executor.tool_call_log.failures" &&
          metric.attributes?.["operation"] === "write" &&
          metric.attributes?.["reason"] === reason,
      )
      .reduce(
        (total, metric) =>
          total + (metric.type === "Counter" ? Number(metric.state.count) : Number.NaN),
        0,
      ),
  );

tests(declarations, {
  "writes-a-requests-calls-together": property(
    {
      calls: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 * toolCallLogInsertRows })),
      unwritten: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 9 })),
    },
    ({ calls, unwritten }) =>
      Effect.gen(function* () {
        const batch = makeToolCallLogBatch();
        const writes: Array<ReadonlyArray<ToolCallId>> = [];
        const drains: Array<Effect.Effect<void>> = [];
        const indexOf = (call: QueuedToolCall) => call.row.startedAt;
        const queued = yield* Effect.forEach(
          Array.from({ length: calls }, (_, index) => index),
          queuedCall,
        );
        const [first, ...rest] = queued;
        if (first === undefined) return;
        const write = (chunk: ReadonlyArray<QueuedToolCall>) =>
          Effect.gen(function* () {
            writes.push(chunk.map((call) => call.row.id));
            if (writes.length === 1) yield* Effect.forEach(rest, queue, { discard: true });
            return new Set(
              chunk.filter((call) => indexOf(call) % unwritten !== 0).map((call) => call.row.id),
            );
          });
        const queue = (call: QueuedToolCall): Effect.Effect<void> =>
          queueToolCall(
            batch,
            call,
            (drain) =>
              Effect.sync(() => {
                drains.push(drain);
              }),
            write,
          );
        yield* queue(first);
        expect(drains.length).toBe(1);
        yield* Effect.forEach(drains.splice(0), (drain) => drain, { discard: true });
        const stored = yield* Effect.forEach(queued, (call) => Deferred.await(call.stored));

        expect(writes.length).toBe(1 + Math.ceil(rest.length / toolCallLogInsertRows));
        expect(writes[0]).toEqual([first.row.id]);
        expect(writes.every((chunk) => chunk.length <= toolCallLogInsertRows)).toBe(true);
        expect(writes.flat()).toEqual(queued.map((call) => call.row.id));
        expect(stored).toEqual(
          queued.map((call) => (indexOf(call) % unwritten === 0 ? undefined : call.row.id)),
        );
        expect(batch).toEqual({ queued: [], draining: false });

        const later = yield* queuedCall(calls * unwritten + 1);
        yield* queue(later);
        expect(drains.length).toBe(1);
        yield* Effect.forEach(drains.splice(0), (drain) => drain, { discard: true });
        expect(yield* Deferred.await(later.stored)).toBe(later.row.id);
        expect(writes.length).toBe(2 + Math.ceil(rest.length / toolCallLogInsertRows));
      }),
  ),
  "reports-dropped-writes": property(
    {
      ending: Schema.Literals(["timeout", "failure"]),
      rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: toolCallLogInsertRows })),
    },
    ({ ending, rows }) =>
      Effect.gen(function* () {
        const spans: Array<Tracer.NativeSpan> = [];
        const tracer = Tracer.make({
          span: (options) => {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);
            return span;
          },
        });
        const logs: Array<{
          readonly level: LogLevel.LogLevel;
          readonly message: unknown;
          readonly annotations: Readonly<Record<string, unknown>>;
        }> = [];
        const logger = Logger.make(({ logLevel, message, fiber }) => {
          logs.push({
            level: logLevel,
            message,
            annotations: fiber.getRef(References.CurrentLogAnnotations),
          });
        });
        const before = yield* droppedRows(ending);
        const beforeFailures = yield* failedWrites(ending);
        const statement =
          ending === "timeout"
            ? Effect.never
            : Effect.fail(new Cause.UnknownError(undefined, "the insert was refused"));
        const clock = yield* makeControlledClock(0);
        const write = statement.pipe(
          reportedToolCallLog("20 seconds", "write", rows),
          Effect.provideService(Tracer.Tracer, tracer),
          Effect.provideService(Clock.Clock, clock.clock),
          Effect.provide(Logger.layer([logger])),
        );
        const outlasted = clock
          .sleeping("20 seconds")
          .pipe(Effect.andThen(clock.advance("20 seconds")), Effect.andThen(Effect.never));
        expect(yield* ending === "timeout" ? Effect.race(write, outlasted) : write).toBeUndefined();

        const span = spans.find((span) => span.name === "product.tool_call_log.write");
        expect(span?.attributes.get("executor.tool_call_log.rows")).toBe(rows);
        const exit = span?.status._tag === "Ended" ? span.status.exit : undefined;
        expect(exit !== undefined && Exit.isFailure(exit)).toBe(true);
        if (ending === "timeout" && exit !== undefined && Exit.isFailure(exit))
          expect(Schema.is(ToolCallLogTimedOut)(Cause.squash(exit.cause))).toBe(true);
        expect(logs).toContainEqual(
          expect.objectContaining({
            level: "Error",
            annotations: expect.objectContaining({
              "executor.tool_call_log.operation": "write",
              "executor.tool_call_log.reason": ending,
              "executor.tool_call_log.rows": rows,
            }),
          }),
        );
        expect((yield* droppedRows(ending)) - before).toBe(rows);
        expect((yield* failedWrites(ending)) - beforeFailures).toBe(1);
      }),
  ),
});
