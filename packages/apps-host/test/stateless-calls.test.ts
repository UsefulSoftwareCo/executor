import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import type { SqlClient } from "effect/sql";
import { PlatformStopped } from "../src/contracts/host-api.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { statelessHost, statelessHostWith, type StatelessHost } from "../testing/stateless-host.ts";
import declarations from "./stateless-calls.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const calledAt = (host: StatelessHost, path: string) =>
  Effect.gen(function* () {
    const plane = yield* makeControlPlane({
      host: Effect.succeed({
        fetchFor: () => host.fetch,
        records: () => Effect.succeed({ ok: true, value: undefined }),
      } as unknown as AppsHost),
      sql: {} as SqlClient.SqlClient,
      toolSearch: {} as Parameters<typeof makeControlPlane>[0]["toolSearch"],
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
    });
    return yield* plane.callTool(host.app, path, undefined, {
      name: "write",
      inputSchema: { type: "object" },
      arguments: {},
    });
  }).pipe(Effect.provide(Layer.mergeAll(SecureRandom.layerWebCrypto, Digest.layerWebCrypto)));

tests(declarations, {
  "refused-call-says-it-did-not-run": property(
    { why: Schema.Literals(["full", "removed"]) },
    ({ why }) =>
      Effect.gen(function* () {
        const host = yield* statelessHostWith(
          undefined,
          why === "full" ? { databaseBytes: 1 } : undefined,
        );
        if (why === "removed")
          expect(yield* promise(() => host.remove()), host.output()).toBe(true);
        else
          expect(
            yield* promise(() =>
              host.until(
                (records) => records.find((each) => each.errorTag === "DatabaseFull"),
                10_000,
              ),
            ),
            host.output(),
          ).toBeDefined();
        const failure = yield* Effect.flip(calledAt(host, "/mcp"));
        expect(failure, host.output()).toBeInstanceOf(PlatformStopped);
        if (!(failure instanceof PlatformStopped)) return;
        expect(failure.stop.tag).toBe("NotStarted");
        expect(failure.stop.retryable).toBe(false);
        expect(failure.stop.message).toMatch(
          why === "full"
            ? /^The app's database holds .* the call did not run\.$/u
            : /^This app (?:was removed|has no active version)\. .* the call did not run\.$/u,
        );
      }).pipe(Effect.scoped),
    { runs: 1, regressions: { full: { why: "full" }, removed: { why: "removed" } } },
  ),
  "app-cannot-say-a-call-did-not-run": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        for (const path of ["/claim", "/claim?body=1"]) {
          const failure = yield* Effect.flip(calledAt(host, path));
          expect(failure, `${path}: ${String(failure)}`).not.toBeInstanceOf(PlatformStopped);
        }
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "streamed-response-uses-the-database-after-headers": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const streamed = yield* promise(() => host.call("GET", "/stream"));
        expect(streamed.status, host.output()).toBe(200);
        expect(streamed.text.split("\n"), host.output()).toEqual([
          "headers sent",
          "transaction committed",
          "notes 2",
          "",
        ]);
        const notes = yield* promise(() => host.json<ReadonlyArray<string>>("GET", "/notes"));
        expect(notes).toEqual(["in transaction", "after headers"]);
        const row = yield* promise(() =>
          host.until((records) => records.find((each) => each.name === "GET /stream"), 10_000),
        );
        expect(row?.outcome, host.output()).toBe("ok");
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "failed-call-transaction-rolled-back-at-once": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const failed = yield* promise(() => host.call("POST", "/abandon"));
        expect(failed.status, host.output()).not.toBe(200);
        const read = yield* promise(() => host.call("GET", "/notes"));
        expect(read.status, host.output()).toBe(200);
        expect(JSON.parse(read.text)).toEqual([]);
        expect(read.ms, host.output()).toBeLessThan(4_000);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "app-sql-cannot-reach-host-tables": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        yield* promise(() => host.call("GET", "/notes"));
        const hostRows = yield* promise(() => host.records());
        expect(hostRows.length, host.output()).toBeGreaterThan(0);
        const tables = yield* promise(() =>
          host.json<{ readonly rows: ReadonlyArray<ReadonlyArray<unknown>> }>("POST", "/sql", {
            sql: "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
          }),
        );
        const names = tables.rows.map((row) => String(row[0]));
        expect(names.filter((name) => !name.startsWith("_cf_"))).toEqual([
          "due",
          "notes",
          "wake_hold",
        ]);
        for (const sql of [
          "SELECT count(*) FROM records_invocations",
          "SELECT count(*) FROM admissions",
          "DELETE FROM records_invocations",
          "DROP TABLE admissions",
        ]) {
          const answer = yield* promise(() => host.call("POST", "/sql", { sql }));
          expect(answer.status, sql).toBe(400);
          expect(answer.text, sql).toMatch(/no such table/u);
        }
        const after = yield* promise(() => host.records());
        expect(after.length).toBeGreaterThanOrEqual(hostRows.length);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "stopped-call-ends-its-stream-and-tells-the-app": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const streaming = host.call("GET", "/forever");
        const started = yield* promise(() =>
          host.observedUntil(
            (seen) => (seen.seen.includes("forever-started") ? true : undefined),
            10_000,
          ),
        );
        expect(started, host.output()).toBe(true);
        expect(host.observed().seen).not.toContain("stopped-true");
        const deployed = host.redeploy();
        const ended = yield* promise(() => host.within(streaming, 20_000));
        expect(ended, "the stream still runs 20 s after the deploy began").toBeDefined();
        if (ended === undefined) return;
        expect(ended.text, host.output()).toMatch(/stopped while it was answering|broke off/u);
        expect((yield* promise(() => deployed)).ok, host.output()).toBe(true);
        const told = yield* promise(() =>
          host.observedUntil(
            (seen) =>
              seen.seen.includes("stopped-true") && seen.seen.includes("forever-cancelled")
                ? seen.seen
                : undefined,
            5_000,
          ),
        );
        expect(told, JSON.stringify(host.observed().seen)).toBeDefined();
        const row = yield* promise(() =>
          host.until((records) => records.find((each) => each.name === "GET /forever"), 10_000),
        );
        expect(row?.outcome, host.output()).toBe("cut_off");
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
