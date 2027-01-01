import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { startRecords } from "../testing/prepare-records.ts";
import declarations from "./app-database.verifies.ts";

const query = (sql: string) => ({ sql, maxRows: 100, maxBytes: 100_000, maxCellChars: 200 });

const counted = (rows: number, select: string) =>
  `WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < ${rows}) SELECT ${select} FROM r`;

interface Outcome {
  readonly ok: boolean;
  readonly error?: string | { readonly name: string; readonly message: string };
}

interface Transacted {
  readonly value: {
    readonly ended: { readonly ok: boolean; readonly value?: string; readonly error?: string };
    readonly ms: number;
    readonly outcomes: ReadonlyArray<Outcome | null>;
    readonly released: number;
    readonly rows: ReadonlyArray<ReadonlyArray<unknown>>;
  };
}

const workerdOnce = Effect.acquireRelease(
  Effect.promise(() => startRecords()),
  (started) => Effect.promise(() => started.stop()),
);

interface Read {
  readonly ok: boolean;
  readonly value?: { readonly rows: ReadonlyArray<ReadonlyArray<unknown>> };
}

tests(declarations, {
  "legacy-facet-data-readable-by-app-database": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* Effect.acquireRelease(
          Effect.promise(() => startRecords()),
          (started) => Effect.promise(() => started.stop()),
        );
        const object = "app_legacy";
        const legacy = yield* Effect.promise(() =>
          workerd.post<{ readonly value: Read }>(
            "/legacy",
            {
              setup: [
                "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
                "INSERT INTO notes (body) VALUES ('first'), ('second')",
              ],
              query: query("SELECT body FROM notes ORDER BY id"),
            },
            object,
          ),
        );
        expect(legacy.value.value?.rows).toEqual([["first"], ["second"]]);
        yield* Effect.promise(() => workerd.restart());
        const read = yield* Effect.promise(() =>
          workerd.post<{
            readonly value: {
              readonly failed: ReadonlyArray<string>;
              readonly read: Read;
              readonly bytes: number;
            };
          }>(
            "/database",
            {
              setup: ["INSERT INTO notes (body) VALUES ('third')"],
              query: query("SELECT body FROM notes ORDER BY id"),
            },
            object,
          ),
        );
        expect(read.value.failed).toEqual([]);
        expect(read.value.read.value?.rows).toEqual([["first"], ["second"], ["third"]]);
        expect(read.value.bytes).toBeGreaterThan(0);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "oversized-results-refused": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const { value } = yield* Effect.promise(() =>
          workerd.post<{
            readonly value: {
              readonly execs: ReadonlyArray<Outcome & { readonly rows?: number }>;
              readonly batch: Outcome;
              readonly read: Outcome & { readonly rows?: number; readonly truncated?: boolean };
              readonly after: Outcome & { readonly rows?: number };
            };
          }>(
            "/results",
            {
              statements: [
                counted(150_000, "n"),
                counted(20_000, "randomblob(1024)"),
                counted(2_000, "randomblob(1024)"),
              ],
              batch: Array.from({ length: 2_001 }, () => "SELECT 1"),
              query: {
                sql: counted(10_000, "hex(randomblob(1024))"),
                maxRows: 1e9,
                maxBytes: 1e12,
                maxCellChars: 1e9,
              },
            },
            "app_results",
          ),
        );
        const [rows, bytes, fits] = value.execs;
        expect(rows).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^SqlResultRefused: .*100000 rows/u),
        });
        expect(bytes).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^SqlResultRefused: .*bytes/u),
        });
        expect(fits).toEqual({ ok: true, rows: 2_000 });
        expect(value.batch).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^SqlResultRefused: .*2001 statements/u),
        });
        expect(value.read).toMatchObject({ ok: true, truncated: true });
        expect(value.read.rows).toBeLessThan(10_000);
        expect(value.after).toEqual({ ok: true, rows: 1 });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "savepoint-outcome-is-its-own": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const setup = ["CREATE TABLE IF NOT EXISTS kept (tag TEXT NOT NULL)"];
        const insert = (tag: string) => ({
          op: "exec",
          statement: { sql: `INSERT INTO kept (tag) VALUES ('${tag}')` },
        });
        const recovered = yield* Effect.promise(() =>
          workerd.post<Transacted>(
            "/transaction",
            {
              setup,
              steps: [
                { op: "exec", statement: { sql: "INSERT INTO missing_table VALUES (1)" } },
                { op: "savepoint" },
                insert("nested"),
                { op: "release" },
                { op: "commit" },
              ],
              read: "SELECT tag FROM kept ORDER BY rowid",
            },
            "app_savepoints",
          ),
        );
        const outcomes = recovered.value.outcomes;
        expect(outcomes[0]).toBeNull();
        expect(outcomes[1]).toMatchObject({ ok: false });
        expect(outcomes[2], "the savepoint's own outcome").toEqual({ ok: true, value: null });
        expect(outcomes[3]).toMatchObject({ ok: true });
        expect(recovered.value.ended).toEqual({ ok: true, value: "committed" });
        expect(recovered.value.rows).toEqual([["nested"]]);
        const deep = yield* Effect.promise(() =>
          workerd.post<Transacted>(
            "/transaction",
            {
              steps: [
                ...Array.from({ length: 32 }, () => ({ op: "savepoint" })),
                insert("deep"),
                { op: "savepoint" },
                { op: "commit" },
              ],
              read: "SELECT tag FROM kept ORDER BY rowid",
            },
            "app_savepoints",
          ),
        );
        const deepOutcomes = deep.value.outcomes;
        expect(deepOutcomes.slice(1, 33).every((outcome) => outcome?.ok === true)).toBe(true);
        expect(deepOutcomes[33]).toMatchObject({ ok: true });
        expect(deepOutcomes[34]).toMatchObject({
          ok: false,
          error: { name: "SqlTxnProtocol", message: expect.stringContaining("at most 32") },
        });
        expect(deep.value.ended).toEqual({ ok: true, value: "committed" });
        expect(deep.value.rows).toEqual([["nested"], ["deep"]]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "transaction-commands-released": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const setup = ["CREATE TABLE IF NOT EXISTS held (n INTEGER NOT NULL)"];
        const insert = { sql: "INSERT INTO held (n) VALUES (1)" };
        const transact = (steps: ReadonlyArray<unknown>) =>
          Effect.promise(() =>
            workerd.post<Transacted>(
              "/transaction",
              { setup, steps, read: "SELECT count(*) FROM held" },
              "app_released",
            ),
          );
        const body = [
          { op: "exec", statement: { sql: "INSERT INTO missing_table VALUES (1)" } },
          { op: "savepoint" },
          { op: "batch", statements: [insert, insert] },
          { op: "rollbackTo" },
          { op: "savepoint" },
          { op: "exec", statement: insert },
          { op: "release" },
        ];
        const committed = yield* transact([...body, { op: "commit" }]);
        expect(committed.value.ended).toEqual({ ok: true, value: "committed" });
        expect(committed.value.rows).toEqual([[1]]);
        expect(committed.value.released).toBe(body.length + 1);
        const rolledBack = yield* transact([...body, { op: "rollback" }]);
        expect(rolledBack.value.ended).toEqual({ ok: true, value: "rolledBack" });
        expect(rolledBack.value.rows).toEqual([[1]]);
        expect(rolledBack.value.released).toBe(body.length + 1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "transaction-lifetime-bounded": property(
    {},
    () =>
      Effect.gen(function* () {
        const workerd = yield* workerdOnce;
        const slow = yield* Effect.promise(() =>
          workerd.post<Transacted>(
            "/transaction",
            {
              setup: ["CREATE TABLE IF NOT EXISTS slow (n INTEGER NOT NULL)"],
              idleTimeoutMs: 1_000,
              transactionLifetimeMs: 1_500,
              steps: [
                ...Array.from({ length: 8 }, (_, n) => ({
                  op: "exec",
                  statement: { sql: `INSERT INTO slow (n) VALUES (${n})` },
                  pauseMs: 400,
                })),
                { op: "commit" },
              ],
              read: "SELECT count(*) FROM slow",
            },
            "app_lifetime",
          ),
        );
        expect(slow.value.ended).toMatchObject({
          ok: false,
          error: expect.stringMatching(/^TransactionAborted: .*past 1500 ms/u),
        });
        expect(slow.value.ms).toBeGreaterThanOrEqual(1_400);
        expect(slow.value.ms).toBeLessThan(3_000);
        expect(slow.value.rows).toEqual([[0]]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
