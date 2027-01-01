import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type RecordsWorkerd, startRecords } from "../testing/prepare-records.ts";
import { statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./record-retention.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const workerdOnce = Effect.acquireRelease(
  promise(() => startRecords()),
  (started) => promise(() => started.stop()),
);

const day = 24 * 60 * 60 * 1000;
const start = 1_700_000_000_000;
const smallLimit = { maxBytes: 400_000, markers: 200 };

const call = (id: string, outcome: string) => ({
  id: `call-${id}`,
  kind: "tool",
  name: "search",
  via: "mcp",
  callerUser: null,
  callerOrg: null,
  reference: null,
  traceId: id,
  version: null,
  startedAt: start,
  durationMs: 5,
  outcome,
  statusCode: null,
  errorTag: null,
  errorMessage: null,
  bytesOut: null,
});

const span = (id: string, startedAt = start, status: "ok" | "error" = "ok", size = 0) => ({
  traceId: id,
  spanId: `span-${id}`,
  parentSpanId: null,
  name: "POST",
  kind: "server",
  startTime: String(BigInt(startedAt) * 1_000_000n),
  endTime: String(BigInt(startedAt + 5) * 1_000_000n),
  status,
  attributes: { body: "x".repeat(size) },
  events: [],
});

const recordsOf = (workerd: RecordsWorkerd, object: string, maxBytes?: number) => {
  const run = <A>(method: string, args: ReadonlyArray<unknown>, now = start) =>
    workerd.post<{
      readonly value: A;
      readonly rowsRead: number;
      readonly rowsWritten: number;
    }>("/records", { method, args, now, maxBytes }, object);
  const column = async (query: string) => {
    const { value } = await run<{
      readonly value: { readonly rows: ReadonlyArray<ReadonlyArray<unknown>> };
    }>("query", [query]);
    return value.value.rows.map(([first]) => first);
  };
  return {
    run,
    column,
    cleanUp: (now: number, budget = 500) => run("prune", [budget], now),
    traces: (spans: ReadonlyArray<ReturnType<typeof span>>) =>
      run("ingest", [{ spans, logs: [] }, { version: null }]),
    markers: () => column("SELECT id FROM records_removed ORDER BY rowid"),
    sql: (...setup: ReadonlyArray<string>) =>
      workerd.post(
        "/host-sql",
        { setup, query: { sql: "SELECT 1", maxRows: 1, maxBytes: 100, maxCellChars: 100 } },
        object,
      ),
  };
};

const numbered = (from: number, count: number) =>
  Array.from({ length: count }, (_, at) => `trace-${from + at}`);

tests(declarations, {
  "markers-under-the-limit-are-not-read": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records");
        const kept = 10_000;
        yield* promise(() => records.cleanUp(start));
        yield* promise(() =>
          records.sql(
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${kept})
             INSERT INTO records_removed (kind, id, ended_at, removed_at, reason)
             SELECT 'trace', 'trace-' || i, ${start}, ${start}, 'period' FROM n`,
          ),
        );
        const { rowsRead } = yield* promise(() => records.cleanUp(start));
        expect(rowsRead).toBeLessThan(50);
        expect(
          yield* promise(() => records.column("SELECT count(*) FROM records_removed")),
        ).toEqual([kept]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "newest-markers-stay-at-the-limit": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const reasons = "SELECT DISTINCT reason FROM records_removed";

        const aged = recordsOf(workerd, "aged", smallLimit.maxBytes);
        const old = numbered(0, 260);
        yield* promise(() => aged.traces(old.map((id, at) => span(id, start + at))));
        for (const later of [1_000, 2_000, 3_000])
          yield* promise(() => aged.cleanUp(start + 30 * day + later, 90));
        expect(yield* promise(() => aged.column("SELECT trace_id FROM records_traces"))).toEqual(
          [],
        );
        expect(yield* promise(() => aged.column(reasons))).toEqual(["period"]);
        expect(yield* promise(() => aged.markers())).toEqual(old.slice(-smallLimit.markers));

        const large = recordsOf(workerd, "large", smallLimit.maxBytes);
        const recent = numbered(0, 600);
        for (const from of [0, 300]) {
          const batch = recent.slice(from, from + 300);
          yield* promise(() =>
            large.traces(batch.map((id, at) => span(id, start + from + at, "ok", 4_000))),
          );
          yield* promise(() => large.cleanUp(start + 1_000 + from));
        }
        const left = yield* promise(() =>
          large.column("SELECT trace_id FROM records_traces ORDER BY started_at"),
        );
        const removed = recent.slice(0, recent.length - left.length);
        expect(left).toEqual(recent.slice(removed.length));
        expect(removed.length).toBeGreaterThan(300 + smallLimit.markers / 2);
        expect(yield* promise(() => large.column(reasons))).toEqual(["cap"]);
        expect(yield* promise(() => large.markers())).toEqual(removed.slice(-smallLimit.markers));
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-long-clean-up-goes-in-steps": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd, "records", smallLimit.maxBytes);
        const all = numbered(0, 9_000);
        yield* Effect.forEach(
          numbered(0, 9).map((_, at) => at * 1_000),
          (from) =>
            promise(() =>
              records.traces(
                all.slice(from, from + 1_000).map((id, at) => span(id, start + from + at)),
              ),
            ),
        );
        const parts = 4_000;
        yield* promise(() =>
          records.sql(
            `INSERT INTO records_runs (run, kind, name, execution_id, status, started_at, updated_at, ended_at, executions, generation)
             VALUES ('long', 'workflow', 'long', 'long', 'completed', ${start - 20}, ${start - 10}, ${start - 10}, 1, 1)`,
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${parts})
             INSERT INTO records_steps (run, generation, step, attempt, started_at, status, replayed, duration_ms)
             SELECT 'long', 1, 'step-' || i, 1, ${start - 20}, 'ok', 0, 1 FROM n`,
          ),
        );
        const count = () =>
          records.column("SELECT count(*) FROM records_traces").then(([kept]) => Number(kept));
        const steps = yield* Effect.forEach(numbered(0, 40), () =>
          promise(async () => {
            const step = await records.run<{ readonly more: boolean }>(
              "prune",
              [500],
              start + 1_000,
            );
            await workerd.restart();
            return { more: step.value.more, written: step.rowsWritten, left: await count() };
          }),
        );
        const working = steps.filter((step) => step.more);
        expect(working.length).toBeGreaterThan(5);
        expect(working.length).toBeLessThan(steps.length - 1);
        expect(steps.slice(0, working.length)).toEqual(working);
        const removedRows = 5_000;
        const trimmedMarkers = 5_000;
        expect(Math.max(...steps.map((step) => step.written))).toBeLessThan(
          removedRows + trimmedMarkers,
        );
        const left = [all.length, ...steps.map((step) => step.left)];
        expect(left).toEqual([...left].sort((one, other) => other - one));
        const kept = left.at(-1)!;
        const batch = 50;
        expect((1 + all.length - kept) % batch).toBe(0);
        expect(yield* promise(() => records.column("SELECT count(*) FROM records_steps"))).toEqual([
          0,
        ]);
        const { bytes } = yield* promise(() =>
          workerd.post<{ readonly bytes: number }>("/size", {}, "records"),
        );
        const markersOfOneStep = 0.3;
        expect(bytes).toBeLessThanOrEqual(smallLimit.maxBytes);
        expect(bytes).toBeGreaterThan(smallLimit.maxBytes * (1 - markersOfOneStep));
        expect(
          yield* promise(() =>
            records.column("SELECT trace_id FROM records_traces ORDER BY started_at LIMIT 1"),
          ),
        ).toEqual([all.at(-kept)]);
        expect(yield* promise(() => records.markers())).toEqual(
          all.slice(0, -kept).slice(-smallLimit.markers),
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-begun-batch-is-finished-first": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd, "records", smallLimit.maxBytes);
        const cleanUp = () =>
          records.run<{ readonly more: boolean }>("prune", [500], start + 1_000);
        yield* promise(() => cleanUp());
        yield* promise(() =>
          records.sql(
            `INSERT INTO records_runs (run, kind, name, execution_id, status, started_at, updated_at, ended_at, executions, generation)
             VALUES ('long', 'workflow', 'long', 'long', 'failed', ${start - 20}, ${start - 10}, ${start - 10}, 1, 1)`,
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
             INSERT INTO records_steps (run, generation, step, attempt, started_at, status, replayed, duration_ms, error)
             SELECT 'long', 1, 'step-' || i, 1, ${start - 20}, 'failed', 0, 1, '${"x".repeat(100)}' FROM n`,
          ),
        );
        const steps = () => records.column("SELECT count(*) FROM records_steps");
        const first = yield* promise(() => cleanUp());
        expect(first.value.more).toBe(true);
        expect(Number((yield* promise(steps))[0])).toBeGreaterThan(0);
        yield* promise(() => records.run("invocation", [call("later", "ok")]));
        yield* promise(() => workerd.restart());
        const later = yield* Effect.forEach(numbered(0, 10), () => promise(cleanUp));
        expect(later.at(-1)!.value.more).toBe(false);
        expect(yield* promise(steps)).toEqual([0]);
        expect(yield* promise(() => records.column("SELECT run FROM records_runs"))).toEqual([]);
        expect(yield* promise(() => records.markers())).toEqual(["long"]);
        expect(yield* promise(() => records.column("SELECT id FROM records_invocations"))).toEqual([
          "call-later",
        ]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-changed-record-leaves-the-batch": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records", smallLimit.maxBytes);
        const cleanUp = () =>
          records.run<{ readonly more: boolean }>("prune", [500], start + 1_000);
        yield* promise(() => cleanUp());
        yield* promise(() =>
          records.sql(
            `INSERT INTO records_runs (run, kind, name, execution_id, status, started_at, updated_at, ended_at, executions, generation)
             VALUES ('again', 'workflow', 'again', 'again', 'completed', ${start - 20}, ${start - 10}, ${start - 10}, 1, 1)`,
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
             INSERT INTO records_steps (run, generation, step, attempt, started_at, status, replayed, duration_ms, error)
             SELECT 'again', 1, 'step-' || i, 1, ${start - 20}, 'ok', 0, 1, '${"x".repeat(100)}' FROM n`,
          ),
        );
        yield* promise(() => records.run("invocation", [call("same-batch", "ok")]));
        expect((yield* promise(() => cleanUp())).value.more).toBe(true);
        yield* promise(() =>
          records.sql(
            "DELETE FROM records_steps WHERE rowid NOT IN (SELECT rowid FROM records_steps LIMIT 10)",
            `UPDATE records_runs SET generation = 2, ended_at = ${start + 500}, updated_at = ${start + 500}`,
            `UPDATE records_invocations SET duration_ms = 700`,
          ),
        );
        expect((yield* promise(() => cleanUp())).value.more).toBe(false);
        expect(yield* promise(() => records.column("SELECT run FROM records_runs"))).toEqual([
          "again",
        ]);
        expect(yield* promise(() => records.column("SELECT count(*) FROM records_steps"))).toEqual([
          10,
        ]);
        expect(yield* promise(() => records.column("SELECT id FROM records_invocations"))).toEqual([
          "call-same-batch",
        ]);
        expect(yield* promise(() => records.markers())).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-busy-app-is-cleaned-up": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHostWith(undefined, { recordsBytes: 200_000 });
        const waiting = yield* promise(() => host.held());
        const made = 600;
        yield* Effect.forEach(
          Array.from({ length: made }),
          () => promise(() => host.call("GET", "/none")),
          { concurrency: 20, discard: true },
        );
        yield* promise(() => host.json("GET", "/wait?ms=1500"));
        const kept = yield* promise(() => host.callsKept());
        expect(waiting.open(), host.output()).toBe(true);
        expect(kept, host.output()).toBeLessThan(made);
        expect(kept, host.output()).toBeGreaterThan(0);
        expect(yield* promise(() => waiting.letGo()), host.output()).toMatchObject({
          status: 200,
          text: "let go\n",
        });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "earlier-markers-count-after-a-restart": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd, "records", smallLimit.maxBytes);
        const trimAsBefore = `DELETE FROM records_removed WHERE rowid IN (SELECT rowid FROM records_removed
          ORDER BY removed_at DESC LIMIT -1 OFFSET ${smallLimit.markers})`;
        const removed = numbered(0, 420);
        const removedAt = start + 30 * day;
        yield* promise(() => records.cleanUp(start));
        yield* promise(() =>
          records.sql(
            `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299)
             INSERT OR IGNORE INTO records_removed (kind, id, ended_at, removed_at, reason)
             SELECT 'trace', 'trace-' || i, ${start} + i, ${removedAt} + i / 50, 'period' FROM n`,
            trimAsBefore,
          ),
        );
        expect(yield* promise(() => records.markers())).toEqual(removed.slice(100, 300));
        for (const from of [300, 360]) {
          yield* promise(() => workerd.restart());
          const batch = removed.slice(from, from + 60);
          yield* promise(() => records.traces(batch.map((id, at) => span(id, start + from + at))));
          yield* promise(() => records.cleanUp(removedAt + 1_000 + from));
          const newest = removed.slice(from + 60 - smallLimit.markers, from + 60);
          expect(yield* promise(() => records.markers())).toEqual(newest);
          yield* promise(() => records.sql(trimAsBefore));
          expect(yield* promise(() => records.markers())).toEqual(newest);
        }
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "calls-kept-for-their-period": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records");
        const failures = ["crashed", "cut_off", "error", "refused", "undelivered"];
        for (const outcome of ["ok", ...failures])
          yield* promise(() => records.run("invocation", [call(outcome, outcome)]));
        const keptAt = (now: number) =>
          promise(async () => {
            await records.cleanUp(now);
            return records.column("SELECT outcome FROM records_invocations ORDER BY outcome");
          });
        expect(yield* keptAt(start + 30 * day)).toEqual([...failures, "ok"].sort());
        expect(yield* keptAt(start + 30 * day + 1)).toEqual(failures);
        expect(yield* keptAt(start + 90 * day)).toEqual(failures);
        expect(yield* keptAt(start + 90 * day + 1)).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "traces-kept-for-their-period": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records");
        for (const [id, outcome] of [
          ["good", "ok"],
          ["bad-call", "error"],
          ["bad-span", "ok"],
        ] as const)
          yield* promise(() => records.run("invocation", [call(id, outcome)]));
        yield* promise(() =>
          records.traces([
            span("good"),
            span("bad-call"),
            span("bad-span", start, "error"),
            span("no-call"),
          ]),
        );
        const keptAt = (now: number) =>
          promise(async () => {
            await records.cleanUp(now);
            return {
              traces: await records.column("SELECT trace_id FROM records_traces ORDER BY trace_id"),
              markers: await records.column("SELECT id FROM records_removed ORDER BY id"),
            };
          });
        const failed = ["bad-call", "bad-span"];
        const succeeded = ["good", "no-call"];
        const all = [...failed, ...succeeded];
        const removedAt = start + 30 * day + 1;
        expect(yield* keptAt(start + 30 * day)).toEqual({ traces: all, markers: [] });
        expect(yield* keptAt(removedAt)).toEqual({ traces: failed, markers: succeeded });
        const { value } = yield* promise(() => records.run("removed", ["trace", "good"]));
        expect(value).toMatchObject({ endedAt: start + 5, removedAt, reason: "period" });
        expect(yield* keptAt(removedAt + 30 * day)).toEqual({ traces: failed, markers: succeeded });
        expect(yield* keptAt(removedAt + 30 * day + 1)).toEqual({ traces: failed, markers: [] });
        expect(yield* keptAt(start + 90 * day)).toEqual({ traces: failed, markers: [] });
        expect(yield* keptAt(start + 90 * day + 1)).toEqual({ traces: [], markers: failed });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
