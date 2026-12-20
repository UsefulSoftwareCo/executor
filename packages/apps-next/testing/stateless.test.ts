/**
 * The stateless runtime in a real workerd, through the stub host: the app is a Worker Loader
 * entrypoint with no Durable Object of its own, and its database is the host's `AppDatabase`
 * facet, reached through a per-invocation bridge.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHost, type RunningHost } from "./workerd.ts";

interface Reported<A> {
  readonly value: A;
  readonly report: { readonly nextWakeAt: number | null; readonly pagesChanged: boolean } | null;
}

describe("a stateless app on its host", () => {
  let host: RunningHost;
  beforeAll(async () => {
    host = await startHost("stateless");
  });
  afterAll(async () => {
    await host?.stop();
  });

  it("runs a multi-statement migration once, in a transaction, and reports", async () => {
    const first = await host.host<Reported<{ applied: Array<[number, string]> }>>("migrate");
    expect(first.value.applied).toEqual([[1, "init"]]);
    expect(first.report).not.toBeNull();
    const again = await host.host<Reported<{ applied: Array<[number, string]> }>>("migrate");
    expect(again.value.applied).toEqual([]);
  });

  it("keeps the bridge's guarantees: savepoints, refusals, rollback, abandoned and idle transactions", async () => {
    const { value } = await host.host<{ value: Record<string, unknown> }>("bridge-check");
    expect(value["savepoints"]).toBe("committed");
    expect(value["afterSavepoints"]).toEqual([1, 3, 5, 30]);
    expect(value["failedStatement"]).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("no_such_table") },
    });
    expect(value["failedBatch"]).toMatchObject({ ok: false });
    expect(value["guard"]).toContain("transaction open");
    expect(value["openAfter"]).toBe(0);
    expect(value["rollback"]).toBe("rolledBack");
    expect(value["afterRollback"]).toEqual([1, 3, 5, 30]);
    expect(value["openWhileAbandoned"]).toBe(1);
    expect(value["abandoned"]).toContain("TransactionAborted");
    expect(value["abandonedEndMs"]).toBeLessThan(1_000);
    expect(value["afterAbandoned"]).toEqual([1, 3, 5, 30]);
    expect(value["afterEnd"]).toContain("has ended");
    expect(value["idle"]).toContain("TransactionAborted");
    expect(value["idleMs"]).toBeGreaterThanOrEqual(300);
    expect(value["idleMs"]).toBeLessThan(5_000);
    expect(value["afterIdle"]).toEqual([1, 3, 5, 30]);
    expect(value["values"]).toEqual([
      [100, { bytes: [0, 1, 2, 254, 255] }, "blob"],
      [101, null, "null"],
      [102, 1.5, "real"],
      [103, "text ✓", "text"],
    ]);
    expect(value["rowsWritten"]).toBe(4);
  });

  it("round-trips blobs, nulls and numbers through Effect's SqlClient", async () => {
    const bytes = [0, 1, 127, 128, 255];
    expect(
      await host.json("/items", {
        method: "POST",
        user: "u1",
        body: JSON.stringify({ label: "blob", bytes, amount: 1.25 }),
      }),
    ).toEqual({
      label: "blob",
      amount: 1.25,
      returned: bytes,
      read: bytes,
      isBytes: true,
      kind: "blob",
    });
    expect(
      await host.json("/items", {
        method: "POST",
        user: "u1",
        body: JSON.stringify({ label: "empty", bytes: null, amount: null }),
      }),
    ).toEqual({
      label: "empty",
      amount: null,
      returned: null,
      read: null,
      isBytes: true,
      kind: "null",
    });
  });

  it("commits, rolls back and nests transactions with savepoints", async () => {
    const committed = await host.json<Array<string>>("/txn/commit", { method: "POST", user: "u1" });
    expect(committed).toEqual(expect.arrayContaining(["commit-a", "commit-b"]));
    const rolled = await host.json<Array<string>>("/txn/rollback", { method: "POST", user: "u1" });
    expect(rolled).not.toContain("rolled-back");
    const nested = await host.json<Array<string>>("/txn/nested", { method: "POST", user: "u1" });
    expect(nested).toEqual(
      expect.arrayContaining(["outer", "inner-kept", "after-failed-statement:SqlError"]),
    );
    expect(nested).not.toContain("inner-undone");
    expect(nested).not.toContain("deep-undone");
  });

  it("opens a savepoint after a failed statement in its transaction, and commits it", async () => {
    const labels = await host.json<Array<string>>("/txn/recover", { method: "POST", user: "u1" });
    expect(labels).toEqual(expect.arrayContaining(["recover-outer", "recover-nested"]));
    const after = await host.json<Array<string>>("/txn/commit", { method: "POST", user: "u1" });
    expect(after).toEqual(expect.arrayContaining(["recover-outer", "recover-nested"]));
  });

  it("aborts a request's handler when the host stops its call, and still reports", async () => {
    const interrupted = async () =>
      (await host.json<Array<string>>("/items", { user: "u1" })).filter(
        (label) => label === "hang-interrupted",
      ).length;
    const before = await interrupted();
    const reportsBefore = (await host.host<{ reports: number }>("state")).reports;
    const response = await host.fetch("/hang", {
      method: "POST",
      user: "u1",
      headers: { "x-test-stop-after-ms": "300" },
    });
    await response.text();
    expect(await interrupted()).toBe(before + 1);
    expect(await host.host("settled")).toEqual({ settled: true });
    const state = await host.host<{ reports: number; open: number }>("state");
    expect(state.reports).toBeGreaterThan(reportsBefore);
    expect(state.open).toBe(0);
  });

  it("runs more statements in one call than a Worker may make subrequests", async () => {
    const reads = await host.json<{ count: number; ms: number }>("/many?n=10500&mode=read", {
      method: "POST",
      user: "u1",
    });
    expect(reads.count).toBe(0);
    const writes = await host.json<{ count: number; ms: number }>("/many?n=500&mode=write", {
      method: "POST",
      user: "u1",
    });
    expect(writes.count).toBe(500);
    const inTransaction = await host.json<{ count: number; ms: number }>("/many?n=2000&mode=txn", {
      method: "POST",
      user: "u1",
    });
    expect(inTransaction.count).toBe(2_500);
  });

  it("streams a response that uses the database after its headers went out, and reports after", async () => {
    const before = await host.host<{ reports: number; pagesChanged: number }>("state");
    const response = await host.fetch("/stream", { user: "u1" });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("chunk 1 sees 1\nchunk 2 sees 2\nchunk 3 sees 3\n");
    expect(await host.host("settled")).toEqual({ settled: true });
    const after = await host.host<{ reports: number; pagesChanged: number; open: number }>("state");
    expect(after.reports).toBeGreaterThan(before.reports);
    expect(after.pagesChanged).toBeGreaterThan(before.pagesChanged);
    expect(after.open).toBe(0);
  });

  it("runs a workflow it stored from a request, across a durable sleep, from the host's alarm", async () => {
    await host.json("/nap", {
      method: "POST",
      user: "u1",
      body: JSON.stringify({ id: "nap-1", ms: 1_500 }),
    });
    expect(await host.host("settled")).toEqual({ settled: true });
    const steps = await host.json<Array<{ step: string; at: number }>>(`/steps/nap-1`, {
      user: "u1",
    });
    expect(steps.map((s) => s.step)).toEqual(["before", "after"]);
    expect(steps[1]!.at - steps[0]!.at).toBeGreaterThanOrEqual(1_400);
    const state = await host.host<{ log: Array<{ event: string }>; wake: number | null }>("state");
    expect(state.log.some((entry) => entry.event === "work-queued")).toBe(true);
    expect(state.log.some((entry) => entry.event === "alarm")).toBe(true);
    expect(state.wake).toBeNull();
  });

  it("lets a workflow wait suspended with nothing due, and resumes it from a request", async () => {
    await host.json("/held", {
      method: "POST",
      user: "u1",
      body: JSON.stringify({ id: "held-1" }),
    });
    expect(await host.host("settled")).toEqual({ settled: true });
    const held = await host.json<Array<{ step: string }>>(`/steps/held-1`, { user: "u1" });
    expect(held).toHaveLength(1);
    const token = held[0]!.step.replace(/^token:/u, "");
    const quiet = await host.host<{ report: { nextWakeAt: number | null } | null; ms: number }>(
      "wake",
    );
    expect(quiet.report?.nextWakeAt).toBeNull();
    expect(quiet.ms).toBeLessThan(5_000);
    await host.json("/answer", {
      method: "POST",
      user: "u1",
      body: JSON.stringify({ token, value: "yes" }),
    });
    expect(await host.host("settled")).toEqual({ settled: true });
    const steps = await host.json<Array<{ step: string }>>(`/steps/held-1`, { user: "u1" });
    expect(steps.map((s) => s.step)).toEqual([`token:${token}`, "answered:yes"]);
  });

  it("answers Executor's read-only query from the host's database alone", async () => {
    const read = await host.host<{
      value: { ok: boolean; value?: { rows: Array<Array<unknown>> } };
    }>("query", {
      sql: "SELECT count(*) FROM items WHERE label = 'blob'",
    });
    expect(read.value).toMatchObject({ ok: true, value: { rows: [[1]] } });
    const write = await host.host<{ value: { ok: boolean; error?: { reason: string } } }>("query", {
      sql: "DELETE FROM items",
    });
    expect(write.value).toMatchObject({ ok: false, error: { reason: "QueryRefused" } });
  });
});

describe("scheduled jobs across stateless wakes", () => {
  let host: RunningHost;
  beforeAll(async () => {
    host = await startHost("cron-guard");
  });
  afterAll(async () => {
    await host?.stop();
  });

  it("runs every slot once and never overlaps a job with itself, under concurrent requests and wakes", async () => {
    await host.host("migrate");
    await host.host("wake");
    const burst = () => {
      for (let i = 0; i < 5; i++) void host.host("wake").catch(() => undefined);
      return Promise.all(
        Array.from({ length: 20 }, () => host.fetch("/runs", { user: "u1" }).then((r) => r.text())),
      );
    };
    const ended = (job: string, atLeast: number) =>
      host.host("until", {
        sql: `SELECT count(*) FROM cron_runs WHERE job = '${job}' AND ended IS NOT NULL`,
        atLeast,
      });
    await burst();
    expect(await ended("default", 2)).toEqual({ reached: true });
    await burst();
    expect(await ended("default", 4)).toEqual({ reached: true });
    expect(await ended("serial", 4)).toEqual({ reached: true });
    const { value } = await host.host<{
      value: { rows: Array<[string, string, number, number | null]> };
    }>("sql", { sql: "SELECT job, slot, started, ended FROM cron_runs ORDER BY started" });
    for (const job of ["default", "serial"]) {
      const runs = value.rows.filter(([name]) => name === job);
      const slots = runs.map(([, slot]) => slot);
      expect(new Set(slots).size, `${job} ran a slot twice: ${slots.join(", ")}`).toBe(
        slots.length,
      );
      for (let i = 1; i < runs.length; i++) {
        const previousEnd = runs[i - 1]![3];
        expect(previousEnd, `${job} started a run while one was running`).not.toBeNull();
        expect(runs[i]![2]).toBeGreaterThanOrEqual(previousEnd!);
      }
    }
    const { value: pending } = await host.host<{ value: { rows: Array<[number]> } }>("sql", {
      sql: "SELECT count(*) FROM cluster_messages WHERE entity_type = 'ClusterCron/default' AND tag = 'run' AND processed = 0",
    });
    expect(pending.rows[0]![0]).toBeLessThanOrEqual(1);
  });
});
