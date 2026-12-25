import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { type RecordsWorkerd, startRecords } from "../testing/prepare-records.ts";
import declarations from "./call-record-finish.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const workerdOnce = Effect.acquireRelease(
  promise(() => startRecords()),
  (started) => promise(() => started.stop()),
);

const start = 1_700_000_000_000;
const unansweredMs = 660_000;

const begun = (id: string, approval: string | null = null) => ({
  id,
  kind: "tool",
  name: "search",
  via: "mcp",
  callerUser: "user",
  callerOrg: "organization",
  reference: "reference",
  traceId: `trace-${id}`,
  version: "build",
  startedAt: start,
  durationMs: 0,
  outcome: "running",
  statusCode: null,
  errorTag: null,
  errorMessage: null,
  bytesOut: null,
  approval,
});

const endings = {
  ok: { outcome: "ok", statusCode: 200, bytesOut: 5, durationMs: 7, start: "warm" },
  crashed: { outcome: "crashed", errorTag: "Error", errorMessage: "boom", durationMs: 9 },
  defect: {
    outcome: "tool_error",
    statusCode: 200,
    bytesOut: 3,
    durationMs: 3,
    start: "cold",
    startMs: 12,
    defect: { name: "Error", message: "boom", place: null },
  },
} as const;

const recordsOf = (workerd: RecordsWorkerd, object: string) => {
  const run = <A>(method: string, ...args: ReadonlyArray<unknown>) =>
    workerd.post<{ readonly value: A; readonly rowsWritten: number }>(
      "/records",
      { method, args },
      object,
    );
  return {
    run,
    remove: (id: string) =>
      workerd.post(
        "/host-sql",
        {
          setup: [`DELETE FROM records_invocations WHERE id = '${id}'`],
          query: { sql: "SELECT 1", maxRows: 1, maxBytes: 100, maxCellChars: 100 },
        },
        object,
      ),
    rows: async (where = "1 = 1") => {
      const { value } = await run<{
        readonly value: {
          readonly columns: ReadonlyArray<string>;
          readonly rows: ReadonlyArray<ReadonlyArray<unknown>>;
        };
      }>("query", `SELECT * FROM records_invocations WHERE ${where} ORDER BY id`);
      return value.value.rows.map((row) =>
        Object.fromEntries(value.value.columns.map((column, at) => [column, row[at]])),
      );
    },
  };
};

type Kept = ReturnType<typeof recordsOf>;

const usage = { cpuMs: 11, wallMs: 22 };
const before: Record<
  string,
  { readonly act: (records: Kept, id: string) => Promise<unknown>; readonly leaves: object | null }
> = {
  nothing: { act: async () => {}, leaves: { outcome: "running", cpu_ms: null } },
  usage: {
    act: (records, id) => records.run("usage", { invocation: id, ...usage, outcome: "ok" }),
    leaves: { outcome: "running", cpu_ms: 11, wall_ms: 22 },
  },
  "cpu stop": {
    act: (records, id) =>
      records.run("usage", {
        invocation: id,
        ...usage,
        outcome: "exceededCpu",
        message: "stopped",
      }),
    leaves: { outcome: "crashed", error_tag: "CpuLimitExceeded", cpu_ms: 11 },
  },
  closed: {
    act: (records, id) => records.run("closeCall", id, "Tag", "message", start + 3),
    leaves: { outcome: "crashed", error_tag: "Tag" },
  },
  undelivered: {
    act: (records, id) => records.run("undelivered", id, 499, start + 3),
    leaves: { outcome: "undelivered", status_code: 499 },
  },
  swept: {
    act: (records) => records.run("closeUnanswered", start + unansweredMs + 1, unansweredMs),
    leaves: { outcome: "unknown", error_tag: "OutcomeUnknown" },
  },
  orphaned: {
    act: (records) => records.run("closeRunning", "Tag", "message", start + 5, start + 1),
    leaves: { outcome: "cut_off", error_tag: "Tag" },
  },
  removed: { act: (records, id) => records.remove(id), leaves: null },
};

const cases = Object.entries(before).flatMap(([name, { act, leaves }]) =>
  Object.entries(endings).flatMap(([ending, end]) =>
    [false, true].map((approved) => ({
      id: `${name}, ${ending}${approved ? ", approved" : ""}`,
      act,
      leaves,
      end,
      approved,
    })),
  ),
);

tests(declarations, {
  "finish-matches-a-rewrite": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        expect(cases).toHaveLength(48);
        const written = (method: "invocation" | "finish") =>
          promise(async () => {
            const records = recordsOf(workerd, method);
            for (const { id, act, leaves, end, approved } of cases) {
              const row = begun(id, approved ? `approval-${id}` : null);
              await records.run("begin", row);
              if (approved)
                await records.run("invocation", {
                  ...row,
                  id: `${id}, waiting`,
                  outcome: "awaiting_approval",
                });
              await act(records, id);
              expect(await records.rows(`id = '${id}'`), id).toEqual(
                leaves === null ? [] : [expect.objectContaining(leaves)],
              );
              await records.run(method, { ...row, ...end });
            }
            return records.rows();
          });
        const [finished, rewritten] = yield* Effect.all(
          [written("finish"), written("invocation")],
          { concurrency: "unbounded" },
        );
        expect(finished).toHaveLength(72);
        expect(finished).toEqual(rewritten);
        expect(finished.filter((row) => row.outcome === "awaiting_approval")).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "finish-writes-two-rows": property(
    {},
    () =>
      Effect.gen(function* () {
        const records = recordsOf(yield* workerdOnce, "records");
        for (const [id, end] of Object.entries(endings)) {
          const row = begun(id, `approval-${id}`);
          yield* promise(() => records.run("begin", row));
          const { rowsWritten } = yield* promise(() => records.run("finish", { ...row, ...end }));
          expect(rowsWritten, id).toBeGreaterThan(0);
          expect(rowsWritten, id).toBeLessThanOrEqual(2);
        }
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "finish-restores-a-removed-call": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const records = recordsOf(workerd, "records");
        const row = begun("stream");
        yield* promise(() => records.run("begin", row));
        yield* promise(() =>
          records.run("closeUnanswered", start + unansweredMs + 1, unansweredMs),
        );
        yield* promise(() =>
          workerd.post("/records", { method: "prune", args: [100], maxBytes: 1 }, "records"),
        );
        expect(yield* promise(() => records.rows())).toEqual([]);
        yield* promise(() => records.run("finish", { ...row, ...endings.ok }));
        expect((yield* promise(() => records.run("calls", {}))).value).toEqual([
          expect.objectContaining({ ...row, ...endings.ok }),
        ]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
