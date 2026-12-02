import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  flakyEventsOf,
  minimumRunsForSlowDay,
  samplesOf,
  summaryOf,
  type Candidate,
  type Observation,
} from "../src/contracts/scoreboard.ts";
import { GateReportJson, type GateReport, type JourneySideRun } from "../src/contracts/gate.ts";
import { runOutcomeCounts } from "../src/contracts/scoreboard.ts";
import { boardOf, renderIndex } from "../src/implementation/scoreboard/page.ts";
import {
  evidenceNotStoredDescription,
  evidenceNotStoredDetail,
} from "../src/implementation/proof-publish.ts";
import { stillToFetch } from "../src/implementation/gate/run-artifacts.ts";
import { evidenceIncompleteLine } from "../src/implementation/gate/commands.ts";
import declarations from "./scoreboard-rules.verifies.ts";

const requirement = "cloud-deploy-duration" as const;
const origin = { file: "records", imported: "no" } as const;

const candidate = (
  run: string,
  seconds: number,
  options: { readonly invalid?: boolean; readonly gap?: boolean } = {},
): Candidate => ({
  requirement,
  run,
  title: run,
  setting: "rehearsal",
  where: "test stage",
  startedAt: `2026-11-25T10:${String(Number(run.replace(/\D/gu, "")) % 60).padStart(2, "0")}:00.000Z`,
  seconds,
  steps: [],
  links: [],
  commit: null,
  origin,
  clockGap: options.gap === true ? "starts late" : null,
  invalid: options.invalid === true ? "never served" : null,
});

const interpolated = (values: ReadonlyArray<number>, fraction: number) => {
  const sorted = values.toSorted((left, right) => left - right);
  const position = (sorted.length - 1) * fraction;
  const low = sorted[Math.floor(position)]!;
  const high = sorted[Math.ceil(position)]!;
  return low + (high - low) * (position - Math.floor(position));
};

const outcomes = ["passed", "failed"] as const;

const observation = (
  index: number,
  input: number,
  outcome: (typeof outcomes)[number],
  real: boolean,
): Observation => ({
  check: "gate step test",
  input: `inputs ${input}`,
  outcome,
  at: `2026-11-25T10:00:${String(index).padStart(2, "0")}.000Z`,
  run: { label: `run ${index}`, url: `https://forge.invalid/runs/${index}` },
  setting: real ? "real" : "rehearsal",
  detail: null,
  origin,
});

const RunState = Schema.Struct({
  verdict: Schema.Literals(["pass", "fail"]),
  judged: Schema.Boolean,
  proof: Schema.Literals(["stored", "store", "forge", "none"]),
  headDeaths: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  baseDeaths: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
});
type RunState = typeof RunState.Type;

const gateReportOf = (state: RunState, index: number): GateReport => {
  const commit = String(index).padStart(40, "a");
  const death = (worker: string) => ({
    worker,
    at: "2026-11-27T05:00:30.000Z",
    reason: "exit code null, signal SIGABRT",
    running: [],
    cause: `Cloud's ${worker} died during this run (exit code null, signal SIGABRT) at 2026-11-27T05:00:30.000Z; no journey was running`,
  });
  const side = (name: "after" | "before", deaths: number): JourneySideRun => ({
    side: name,
    shard: 0,
    commit,
    files: [],
    isolation: "loopback-only namespace",
    buildMs: 1,
    runMs: 1,
    overlays: [],
    outcomes: [],
    replay: "bun run journeys",
    ...(deaths === 0
      ? {}
      : {
          productDied: Array.from({ length: deaths }, (_, at) =>
            death(at === 0 ? "Api" : "Dashboard"),
          ),
        }),
  });
  return {
    schema: "executor-gate/v1",
    commits: { head: commit, base: commit, tested: commit },
    tree: commit,
    run: {
      forge: "github",
      id: String(1000 + index),
      attempt: 1,
      url: `https://forge.invalid/runs/${1000 + index}`,
      event: "pull_request",
      ref: "refs/pull/7/merge",
    },
    platform: { os: "linux", arch: "x64", node: "24", bun: "1.4.4", cpus: 16 },
    startedAt: "2026-11-27T05:00:00.000Z",
    totalMs: 1,
    steps: [],
    journeys: [side("after", state.headDeaths), side("before", state.baseDeaths)],
    proofCode: { touched: false, paths: [] },
    timeline: {
      runCreatedAt: "2026-11-27T05:00:00.000Z",
      headCommitAt: null,
      pushedAt: "2026-11-27T04:59:58.000Z",
      verdictPostedAt: `2026-11-27T05:0${3 + (index % 5)}:00.000Z`,
      readAt: "2026-11-27T05:03:00.000Z",
      jobs: [],
    },
    verdict: state.verdict,
    ...(state.judged
      ? {}
      : {
          noVerdict: {
            cause: "machines not prepared" as const,
            detail: "No verdict: a machine could not be prepared, and nothing that ran failed.",
          },
        }),
    ...(state.proof === "none" || !state.judged
      ? {}
      : {
          proof:
            state.proof === "stored"
              ? { stored: true as const }
              : state.proof === "store"
                ? {
                    stored: false as const,
                    cause: "the store refused or failed" as const,
                    detail: "the store answered 500 (request id r1)",
                  }
                : {
                    stored: false as const,
                    cause: "the forge could not return the evidence" as const,
                    detail: evidenceNotStoredDetail,
                  },
        }),
  };
};

tests(declarations, {
  "unjudged-and-unstored-runs-counted-apart": property(
    { runs: Schema.Array(RunState).check(Schema.isBetweenLength(0, 12)) },
    ({ runs }) =>
      Effect.sync(() => {
        const sources = runs.map((state, index) => ({
          schema: "executor-scoreboard-source/v1" as const,
          kind: "gate-report" as const,
          id: `run-${1000 + index}-1-gate-report`,
          origin: { file: `report ${index}`, imported: "no" as const },
          ref: "refs/pull/7/merge",
          addedAt: "2026-11-27T05:04:00.000Z",
          body: JSON.parse(
            Schema.encodeSync(GateReportJson)(gateReportOf(state, index)),
          ) as unknown,
        }));
        const board = boardOf(sources, "2026-11-27T06:00:00.000Z");
        expect(board.refused).toEqual([]);
        const verdictSamples = board.samples.filter(
          (sample) => sample.requirement === "pull-request-verdict-duration",
        );
        const judged = runs.flatMap((state, index) => (state.judged ? [String(1000 + index)] : []));
        expect(verdictSamples.map((sample) => sample.run).toSorted()).toEqual(judged.toSorted());
        const counts = Object.fromEntries(
          runOutcomeCounts(board.outcomes).map((entry) => [entry.kind, entry]),
        );
        const unjudged = runs.filter((state) => !state.judged).length;
        expect(counts["no verdict"]!.runs).toBe(unjudged);
        expect(counts["no verdict"]!.causes.map((cause) => cause.cause)).toEqual(
          unjudged === 0 ? [] : ["machines not prepared"],
        );
        const notStored = (proof: RunState["proof"]) =>
          runs.filter((state) => state.judged && state.proof === proof).length;
        const byCause = Object.fromEntries(
          counts["proof not stored"]!.causes.map((cause) => [cause.cause, cause.runs]),
        );
        expect(counts["proof not stored"]!.runs).toBe(notStored("store") + notStored("forge"));
        expect(byCause["the store refused or failed"] ?? 0).toBe(notStored("store"));
        expect(byCause["the forge could not return the evidence"] ?? 0).toBe(notStored("forge"));
        expect(counts["Cloud worker died"]!.runs).toBe(
          runs.filter((state) => state.headDeaths + state.baseDeaths > 0).length,
        );
        const onHead = runs.filter((state) => state.headDeaths > 0).length;
        expect(
          counts["Cloud worker died"]!.causes.find(
            (cause) => cause.cause === "Api on the head side",
          )?.runs ?? 0,
        ).toBe(onHead);
        const page = renderIndex(board);
        expect(page).toContain("Counted on their own");
        for (const entry of Object.values(counts))
          if (entry.runs > 0) expect(page).toContain(`${entry.runs} run`);
        expect(evidenceNotStoredDescription.length).toBeLessThanOrEqual(140);
        expect(evidenceNotStoredDescription).toBe(
          "Not stored: GitHub could not return the run's evidence (artifact download failed). See the run.",
        );
      }),
  ),
  "evidence-that-did-not-arrive-is-named": property(
    {
      machines: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
      firstFails: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 63 }))),
      secondFails: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 63 }))),
    },
    ({ machines, firstFails, secondFails }) =>
      Effect.sync(() => {
        const chosen = Array.from({ length: machines }, (_, index) => ({
          id: 9_000 + index,
          name: `evidence-journeys-after-${index}-attempt-1`,
          created_at: "2026-11-27T10:00:00.000Z",
          expired: false,
        }));
        const markers = new Map<string, string>();
        const pass = (fails: ReadonlyArray<number>) => {
          const fetching = stillToFetch(chosen, (name) => markers.get(name));
          const failed = new Set(fails.map((index) => chosen[index % machines]!.name));
          for (const artifact of fetching)
            if (!failed.has(artifact.name)) markers.set(artifact.name, String(artifact.id));
          return { fetching, failed: fetching.filter((artifact) => failed.has(artifact.name)) };
        };
        const first = pass(firstFails);
        expect(first.fetching).toEqual(chosen);
        const second = pass(secondFails);
        expect(second.fetching.map((artifact) => artifact.name).toSorted()).toEqual(
          first.failed.map((artifact) => artifact.name).toSorted(),
        );
        const missing = second.failed.map((artifact) => artifact.name);
        for (const artifact of chosen)
          expect(markers.has(artifact.name)).toBe(!missing.includes(artifact.name));
        if (missing.length === 0) return;
        const line = evidenceIncompleteLine(missing);
        expect(line).toContain(`${missing.length} journey machine`);
        for (const name of missing) expect(line).toContain(name);
        const commit = "a".repeat(40);
        const board = boardOf(
          [
            {
              schema: "executor-scoreboard-source/v1",
              kind: "gate-report",
              id: "run-1-1-gate-report",
              origin: { file: "report", imported: "no" },
              ref: "refs/pull/7/merge",
              addedAt: "2026-11-27T10:05:00.000Z",
              body: JSON.parse(
                Schema.encodeSync(GateReportJson)({
                  ...gateReportOf(
                    {
                      verdict: "pass",
                      judged: true,
                      proof: "stored",
                      headDeaths: 0,
                      baseDeaths: 0,
                    },
                    1,
                  ),
                  commits: { head: commit, base: commit, tested: commit },
                  evidenceNotDownloaded: missing,
                }),
              ) as unknown,
            },
          ],
          "2026-11-27T11:00:00.000Z",
        );
        const counted = runOutcomeCounts(board.outcomes).find(
          (entry) => entry.kind === "evidence not downloaded",
        )!;
        expect(counted.runs).toBe(1);
        expect(counted.causes[0]!.outcomes[0]!.detail).toContain(`${missing.length} machine`);
      }),
  ),
  "figures-from-counted-runs": property(
    {
      runs: Schema.Array(
        Schema.Struct({
          seconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 })),
          invalid: Schema.Boolean,
          duplicate: Schema.Boolean,
        }),
      ).check(Schema.isBetweenLength(0, 24)),
    },
    ({ runs }) =>
      Effect.sync(() => {
        const candidates = runs.flatMap((entry, index) => {
          const own = candidate(`r${index}`, entry.seconds, { invalid: entry.invalid });
          return entry.duplicate
            ? [
                candidate(`r${index}`, entry.seconds + 7, { gap: true, invalid: entry.invalid }),
                own,
              ]
            : [own];
        });
        const samples = samplesOf(candidates);
        expect(samples).toHaveLength(runs.length);
        for (const sample of samples) expect(sample.clockGap).toBeNull();
        const counted = runs.filter((entry) => !entry.invalid).map((entry) => entry.seconds);
        const summary = summaryOf(requirement, samples);
        if (counted.length === 0) {
          expect(summary).toBeUndefined();
          return;
        }
        expect(summary?.runs).toBe(counted.length);
        expect(summary?.typicalSeconds).toBeCloseTo(interpolated(counted, 0.5), 9);
        expect(summary?.slowestSeconds).toBe(Math.max(...counted));
        expect(summary?.slowDaySeconds ?? null).toEqual(
          counted.length >= minimumRunsForSlowDay ? interpolated(counted, 0.9) : null,
        );
      }),
  ),
  "flaky-means-same-inputs-disagree": property(
    {
      results: Schema.Array(
        Schema.Struct({
          input: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
          outcome: Schema.Literals(outcomes),
          real: Schema.Boolean,
        }),
      ).check(Schema.isBetweenLength(0, 30)),
    },
    ({ results }) =>
      Effect.sync(() => {
        const observations = results.map((entry, index) =>
          observation(index, entry.input, entry.outcome, entry.real),
        );
        const expected = [0, 1, 2].flatMap((input) => {
          const same = observations.filter((entry) => entry.input === `inputs ${input}`);
          return same.slice(1).flatMap((second, index) => {
            const first = same[index]!;
            return first.outcome === second.outcome
              ? []
              : [
                  {
                    first: first.run.url,
                    second: second.run.url,
                    counted: first.setting === "real" || second.setting === "real",
                  },
                ];
          });
        });
        const listed = flakyEventsOf(observations, []).map((event) => ({
          first: event.first.run.url,
          second: event.second.run.url,
          counted: event.counted,
        }));
        const order = (entry: { readonly second: string }) => entry.second;
        expect(listed.toSorted((a, b) => order(a).localeCompare(order(b)))).toEqual(
          expected.toSorted((a, b) => order(a).localeCompare(order(b))),
        );
        for (const event of flakyEventsOf(observations, [])) {
          expect(event.first.input).toBe(event.second.input);
          expect(event.why.startsWith("Both results came from rehearsal runs")).toBe(
            event.first.setting !== "real" && event.second.setting !== "real",
          );
        }
      }),
  ),
});
