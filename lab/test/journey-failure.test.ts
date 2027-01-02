import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { classifyFailure, journeyVerdict } from "../src/implementation/journey-failure.ts";
import declarations from "./journey-failure.verifies.ts";

const kind = Schema.Literals(["tree", "transcript", "assertion", "step", "environment", "other"]);
const at = Schema.Literals(["start", "opened", "listed", "transcript"]);
const request = Schema.Literals([
  "http://127.0.0.1:4000/assets/apps.js",
  "http://127.0.0.1:4000/assets/router.js",
  "http://127.0.0.1:4000/auth/session",
]);
const detail = Schema.Literals([
  "the recorded tree differs",
  "expected 1 to be 0",
  "a step timed out",
]);

const kernelLine = Schema.Literals([
  "oom-kill:constraint=CONSTRAINT_NONE,task_memcg=/user.slice/session-33.scope,task=chrome-headless,pid=75890,uid=1000",
  "oom-kill:constraint=CONSTRAINT_NONE,task_memcg=/system.slice/docker-ee8c1f0338b3.scope,task=workerd,pid=20437,uid=1000",
]);
const place = Schema.Literals([
  "1 in the run's own cgroup /user.slice/session-33.scope, which holds every journey of the run",
  "in the container executor-lab-1f0338b36e14, which this journey started",
]);

tests(declarations, {
  "follows-memory-kill": property(
    {
      passed: Schema.Boolean,
      kind,
      at,
      detail,
      aborted: Schema.Array(request).check(Schema.isBetweenLength(0, 2)),
      count: Schema.Literals([0, 1, 2, 3]),
      allSuspected: Schema.Boolean,
      places: Schema.Array(place).check(Schema.isBetweenLength(1, 2)),
      lines: Schema.Array(kernelLine).check(Schema.isBetweenLength(0, 2)),
    },
    ({ passed, kind, at, detail, aborted, count, allSuspected, places, lines }) =>
      Effect.sync(() => {
        const suspected = allSuspected ? count : 0;
        const kills =
          count === 0
            ? { count, suspected, places: [], lines: [] }
            : { count, suspected, places, lines };
        const verdict = journeyVerdict(
          passed ? { passed } : { passed, surfaced: { at, kind }, detail },
          aborted,
          kills,
        );
        if (count === 0) {
          expect(verdict).toEqual(
            passed
              ? { status: "passed" }
              : { status: "failed", ...classifyFailure({ at, kind }, detail, aborted) },
          );
          return;
        }
        expect(verdict.status).toBe("failed");
        if (verdict.status !== "failed") return;
        expect(verdict.failure).toEqual({ at: passed ? "end" : at, kind: "environment" });
        expect(verdict.detail).toContain("so this run has no verdict on the product");
        if (allSuspected) expect(verdict.detail).not.toContain("The kernel killed");
        else expect(verdict.detail).toContain("for lack of memory while this journey ran");
        expect(verdict.detail).toContain("no verdict, whether it passed or failed");
        for (const line of kills.lines) expect(verdict.detail).toContain(`kernel: ${line}`);
        for (const place of kills.places) expect(verdict.detail).toContain(`killed: ${place}`);
        if (kills.lines.length === 0)
          expect(verdict.detail).toContain("The kernel log is not readable here");
        if (!passed) {
          expect(verdict.detail).toContain(`${kind} at ${at}`);
          expect(verdict.detail).toContain(detail);
        }
      }),
  ),
  "follows-network-change": property(
    { kind, at, detail, aborted: Schema.Array(request).check(Schema.isBetweenLength(0, 3)) },
    ({ kind, at, detail, aborted }) =>
      Effect.sync(() => {
        const classified = classifyFailure({ at, kind }, detail, aborted);
        if (aborted.length === 0 || kind === "environment") {
          expect(classified).toEqual({ failure: { at, kind }, detail });
          return;
        }
        expect(classified.failure).toEqual({ at, kind: "environment" });
        expect(classified.detail).toContain(
          `Chromium aborted ${aborted.length} requests with net::ERR_NETWORK_CHANGED`,
        );
        expect(classified.detail).toContain(`${kind} at ${at}`);
        expect(classified.detail).toContain(detail);
      }),
  ),
});
