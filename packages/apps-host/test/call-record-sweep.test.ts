import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type RecordsWorkerd, startRecords } from "../testing/prepare-records.ts";
import { type Invocation, statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./call-record-sweep.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const workerdOnce = Effect.acquireRelease(
  promise(() => startRecords()),
  (started) => promise(() => started.stop()),
);

const unansweredMs = 660_000;
const expiredMs = 960_000;

const call = (
  id: string,
  outcome: Invocation["outcome"],
  startedAt: number,
  approval: string | null = null,
): Invocation => ({
  id,
  kind: "tool",
  name: id,
  via: "mcp",
  callerUser: null,
  callerOrg: null,
  reference: null,
  traceId: null,
  version: null,
  startedAt,
  durationMs: 0,
  outcome,
  statusCode: outcome === "ok" ? 200 : null,
  errorTag: null,
  errorMessage: null,
  bytesOut: null,
  approval,
});

const recordsOf = (workerd: RecordsWorkerd) => {
  const run = (method: string, ...args: ReadonlyArray<unknown>) =>
    workerd.post<{ readonly value: unknown; readonly rowsRead: number }>("/records", {
      method,
      args,
    });
  const sql = (...setup: ReadonlyArray<string>) =>
    workerd.post("/host-sql", {
      setup,
      query: { sql: "SELECT 1", maxRows: 1, maxBytes: 100, maxCellChars: 100 },
    });
  return {
    write: (row: Invocation) => run("invocation", row),
    refusal: (method: string, ...args: ReadonlyArray<unknown>) =>
      run(method, ...args).then(
        () => "",
        (cause: unknown) => String(cause),
      ),
    sql,
    sweep: async (now: number) => {
      const unanswered = await run("closeUnanswered", now, unansweredMs);
      const expired = await run("closeExpiredApprovals", now, expiredMs);
      return unanswered.rowsRead + expired.rowsRead;
    },
    closed: async () => {
      const { value } = await run("calls", { limit: 500 });
      return Object.fromEntries(
        (value as ReadonlyArray<Invocation>).map((row) => [
          row.id,
          row.errorTag === null ? row.outcome : [row.outcome, row.errorTag, row.durationMs],
        ]),
      );
    },
  };
};

const start = 1_700_000_000_000;

tests(declarations, {
  "second-sweep-reads-only-new-calls": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce);
        const kept = 10_000;
        yield* promise(() => records.write(call("first", "ok", start)));
        yield* promise(() =>
          records.sql(
            `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${kept - 1})
             INSERT INTO records_invocations (id, kind, name, started_at, duration_ms, outcome, status_code)
             SELECT 'kept' || i, 'tool', 'kept', ${start} + i, 5, 'ok', 200 FROM n`,
          ),
        );
        const now = start + kept + expiredMs;
        expect(yield* promise(() => records.sweep(now))).toBeGreaterThanOrEqual(kept);
        expect(yield* promise(() => records.sweep(now))).toBeLessThan(5);
        yield* promise(() => records.write(call("new", "ok", now)));
        expect(yield* promise(() => records.sweep(now + expiredMs + 1))).toBeLessThan(10);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "open-calls-close-on-time": property(
    {},
    () =>
      Effect.gen(function* () {
        const closesAfterMs = 3_000;
        const graceMs = expiredMs - 15 * 60_000;
        const host = yield* statelessHostWith(undefined, {
          firstResponseCeilingMs: closesAfterMs - graceMs,
        });
        const open = (name: string) =>
          promise(async () => {
            const waiting = host.call("GET", "/wait?ms=12000").then(
              ({ status, text }) => ({ status, text }),
              (cause: unknown) => ({ status: 0, text: String(cause) }),
            );
            const running = await host.until(
              (rows) => rows.find((row) => row.name === "GET /wait" && row.outcome === "running"),
              10_000,
            );
            expect(running, host.output()).toBeDefined();
            const approval = call(
              name,
              "awaiting_approval",
              host.now() - expiredMs + closesAfterMs,
              name,
            );
            await host.note(approval);
            await host.records();
            return { waiting, running: running!.id, approval };
          });
        const closing = (opened: { readonly running: string; readonly approval: Invocation }) =>
          promise(async () => {
            const rows = await host.records();
            const at = (id: string) => rows.find((row) => row.id === id);
            const [running, approval] = [at(opened.running), at(opened.approval.id)];
            expect([running?.outcome, running?.errorTag], host.output()).toEqual([
              "unknown",
              "OutcomeUnknown",
            ]);
            expect([approval?.outcome, approval?.errorTag], host.output()).toEqual([
              "denied",
              "ApprovalExpired",
            ]);
            expect(running!.durationMs).toBeGreaterThan(closesAfterMs);
            expect(approval!.durationMs).toBeGreaterThan(expiredMs);
            return [running!, approval!].map((row) => row.startedAt + row.durationMs);
          });

        const read = yield* open("read");
        yield* promise(() => host.pause(closesAfterMs + 200));
        yield* closing(read);

        const alarmed = yield* open("alarm");
        const before = host.observed().wakes.length;
        yield* promise(() => host.json("POST", `/schedule?in=${closesAfterMs + 1_000}`));
        const wake = yield* promise(() => host.observedUntil((seen) => seen.wakes[before], 10_000));
        expect(wake, host.output()).toBeDefined();
        yield* promise(() => host.pause(500));
        for (const closedAt of yield* closing(alarmed))
          expect(closedAt, host.output()).toBeLessThanOrEqual(wake!.startedAt);

        const answers = yield* promise(() => Promise.all([read.waiting, alarmed.waiting]));
        expect(answers).toEqual(
          Array.from({ length: 2 }, () => ({ status: 200, text: '{"waited":true}' })),
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "open-calls-close-after-restart": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd);
        yield* promise(() => records.write(call("call", "running", start)));
        yield* promise(() => records.write(call("approval", "awaiting_approval", start, "a")));
        yield* promise(() => records.sweep(start + unansweredMs));
        expect(yield* promise(() => records.closed())).toEqual({
          call: "running",
          approval: "awaiting_approval",
        });
        yield* promise(() => workerd.restart());
        yield* promise(() => records.sweep(start + expiredMs + 1));
        expect(yield* promise(() => records.closed())).toEqual({
          call: ["unknown", "OutcomeUnknown", expiredMs + 1],
          approval: ["denied", "ApprovalExpired", expiredMs + 1],
        });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "late-open-calls-close": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce);
        yield* promise(() => records.write(call("deploy", "running", start)));
        const swept = start + expiredMs + 1_000;
        yield* promise(() => records.sweep(swept));
        expect(yield* promise(() => records.closed())).toEqual({
          deploy: ["unknown", "OutcomeUnknown", expiredMs + 1_000],
        });
        yield* promise(() => records.write(call("deploy", "running", start)));
        yield* promise(() => records.write(call("late", "awaiting_approval", start, "a")));
        yield* promise(() => records.sweep(swept + 1_000));
        expect(yield* promise(() => records.closed())).toEqual({
          deploy: ["unknown", "OutcomeUnknown", expiredMs + 2_000],
          late: ["denied", "ApprovalExpired", expiredMs + 2_000],
        });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "failed-sweep-is-repeated": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce);
        yield* promise(() => records.write(call("call", "running", start)));
        yield* promise(() => records.write(call("approval", "awaiting_approval", start, "a")));
        yield* promise(() =>
          records.sql(
            "CREATE TRIGGER refuse BEFORE UPDATE ON records_invocations BEGIN SELECT RAISE(ABORT, 'refused'); END",
          ),
        );
        const now = start + expiredMs + 1;
        for (const [method, limit] of [
          ["closeUnanswered", unansweredMs],
          ["closeExpiredApprovals", expiredMs],
        ] as const)
          expect(yield* promise(() => records.refusal(method, now, limit))).toMatch(/refused/u);
        yield* promise(() => records.sql("DROP TRIGGER refuse"));
        yield* promise(() => records.sweep(now + 1));
        expect(yield* promise(() => records.closed())).toEqual({
          call: ["unknown", "OutcomeUnknown", expiredMs + 2],
          approval: ["denied", "ApprovalExpired", expiredMs + 2],
        });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
