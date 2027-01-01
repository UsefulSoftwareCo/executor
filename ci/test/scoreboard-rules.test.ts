import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  flakyEventsOf,
  daysShown,
  isShown,
  keysToPull,
  minimumRunsForSlowDay,
  samplesOf,
  scoreboardSourceVersion,
  sourceKinds,
  summaryOf,
  type Candidate,
  type Observation,
  type StoredSource,
} from "../src/contracts/scoreboard.ts";
import { GateReport, GateReportJson, type JourneySideRun } from "../src/contracts/gate.ts";
import { runOutcomeCounts } from "../src/contracts/scoreboard.ts";
import { SitePath, scoreboardLimits, sourceKey } from "../src/contracts/scoreboard-store.ts";
import { adapting } from "../src/implementation/scoreboard/adapters.ts";
import {
  boardFrom,
  boardOf,
  renderedFiles,
  type Board,
} from "../src/implementation/scoreboard/page.ts";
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
  const side = (deaths: number): JourneySideRun => ({
    side: "after",
    shard: 0,
    commit,
    files: [],
    isolation: "loopback-only namespace",
    buildMs: 1,
    runMs: 1,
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
    journeys: [side(state.headDeaths)],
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

const gateReportSource = (state: RunState, index: number) =>
  ({
    schema: scoreboardSourceVersion,
    kind: "gate-report" as const,
    id: `run-${1000 + index}-1-gate-report`,
    origin: { file: `report ${index}`, imported: "no" as const },
    ref: "refs/pull/7/merge",
    addedAt: "2026-11-27T05:04:00.000Z",
    body: Schema.encodeSync(GateReport)(gateReportOf(state, index)),
  }) satisfies StoredSource;

tests(declarations, {
  "keeps-only-what-it-shows-of-a-record": property(
    {
      runs: Schema.Array(RunState).check(Schema.isBetweenLength(1, 6)),
      unreadable: Schema.Array(Schema.Literals(sourceKinds)).check(Schema.isMaxLength(4)),
    },
    ({ runs, unreadable }) =>
      Effect.sync(() => {
        const unused = "a part of the record that no page shows";
        const whole = runs.map(gateReportSource);
        const sources: ReadonlyArray<StoredSource> = [
          ...whole.map((source) => ({ ...source, body: { ...source.body, unused } })),
          ...unreadable.map((kind, index) => ({
            ...whole[0]!,
            kind,
            id: `unreadable-${index}`,
            body: { unused },
          })),
        ];
        const reading = adapting();
        for (const source of sources) reading.add(source);
        const adapted = reading.adapted();
        expect(adapted.refused).toHaveLength(unreadable.length);
        expect(adapted.sources).toHaveLength(sources.length);
        expect(JSON.stringify(adapted)).not.toContain(unused);
        const at = "2026-11-27T06:00:00.000Z";
        const readable = adapting();
        for (const source of sources.slice(0, runs.length)) readable.add(source);
        expect(renderedFiles(boardFrom(readable.adapted(), at))).toEqual(
          renderedFiles(boardOf(whole, at)),
        );
      }),
  ),

  "reads-the-last-days-of-gate-runs": property(
    {
      runs: Schema.Array(
        Schema.Struct({
          hoursBefore: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 })),
          filedAgainDaysAgo: Schema.NullOr(
            Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 40 })),
          ),
        }),
      ).check(Schema.isMaxLength(60)),
      others: Schema.Array(Schema.Literals(sourceKinds)).check(Schema.isMaxLength(5)),
    },
    ({ runs, others }) =>
      Effect.gen(function* () {
        const now = "2027-01-20T12:00:00.000Z";
        const daysAgo = (days: number) =>
          new Date(Date.parse(now) - days * 86_400_000).toISOString();
        const daysOld = (addedAt: string) => (Date.parse(now) - Date.parse(addedAt)) / 86_400_000;
        const report = (index: number, attempt: number, days: number) => ({
          kind: "gate-report" as const,
          key: sourceKey("gate-report", `run-${99_990 + index}-${attempt}-gate-report`),
          addedAt: daysAgo(days),
        });
        const first = runs.map((_, index) =>
          report(
            index,
            1,
            runs.slice(index).reduce((sum, { hoursBefore }) => sum + hoursBefore, 0) / 24,
          ),
        );
        const again = runs.flatMap(({ filedAgainDaysAgo }, index) =>
          filedAgainDaysAgo === null
            ? []
            : [report(index, 2, Math.min(filedAgainDaysAgo, daysOld(first[index]!.addedAt)))],
        );
        const rest = others.map((kind, index) => ({
          kind,
          key: sourceKey(kind, `older-${index}`),
          addedAt: "2026-01-01T00:00:00.000Z",
        }));
        const records = [...first.toReversed(), ...again, ...rest];
        const reads: Array<string> = [];
        const pulled = yield* keysToPull(
          records.map(({ key }) => key),
          (key) =>
            Effect.sync(() => {
              reads.push(key);
              return records.find((record) => record.key === key)!.addedAt;
            }),
          now,
        );
        expect(pulled.toSorted()).toEqual(
          [...first.filter(({ addedAt }) => daysOld(addedAt) <= daysShown + 1), ...again, ...rest]
            .map(({ key }) => key)
            .toSorted(),
        );
        expect(reads.length).toBeLessThanOrEqual(Math.ceil(Math.log2(first.length + 1)));
        for (const record of records) {
          const shown = isShown(record, now);
          expect(shown).toBe(
            (record.kind !== "gate-report" && record.kind !== "flake-event") ||
              daysOld(record.addedAt) <= daysShown,
          );
          if (shown) expect(pulled).toContain(record.key);
        }
      }),
  ),

  "unjudged-and-unstored-runs-counted-apart": property(
    { runs: Schema.Array(RunState).check(Schema.isBetweenLength(0, 12)) },
    ({ runs }) =>
      Effect.sync(() => {
        const sources = runs.map(gateReportSource);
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
          runs.filter((state) => state.headDeaths > 0).length,
        );
        const onHead = runs.filter((state) => state.headDeaths > 0).length;
        expect(
          counts["Cloud worker died"]!.causes.find(
            (cause) => cause.cause === "Api on the head side",
          )?.runs ?? 0,
        ).toBe(onHead);
        const page = renderedFiles(board)[0]![1];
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
  "every-run-on-a-page-the-store-takes": property(
    {
      runs: Schema.Int.check(Schema.isBetween({ minimum: 2600, maximum: 4000 })),
      slowest: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2599 })),
    },
    ({ runs, slowest }) =>
      Effect.sync(() => {
        const samples = samplesOf(
          Array.from({ length: runs }, (_, index) => ({
            ...candidate(`r${index}`, index === slowest ? 900 : 60 + (index % 50)),
            startedAt: new Date(Date.UTC(2026, 10, 1) + index * 1_200_000).toISOString(),
            steps: Array.from({ length: 14 }, (_, step) => ({
              name: `Step ${step} of a pipeline, named as a job names it`,
              startSeconds: step * 5,
              seconds: 5,
              within: null,
            })),
          })),
        );
        const files = renderedFiles({
          ...boardOf([], "2027-01-01T00:00:00.000Z"),
          samples,
        });
        const pages = new Map(files);
        expect(pages.size).toBe(files.length);
        expect(files.length).toBeLessThanOrEqual(scoreboardLimits.maxSiteFiles);
        const lists = files.filter(([path]) => path.startsWith(`runs/${requirement}`));
        const total = lists.reduce((sum, [, html]) => sum + Buffer.byteLength(html), 0);
        expect(total).toBeGreaterThan(scoreboardLimits.maxSiteFileBytes);
        for (const [path, html] of files) {
          expect(Schema.is(SitePath)(path)).toBe(true);
          expect(Buffer.byteLength(html)).toBeLessThanOrEqual(scoreboardLimits.maxSiteFileBytes);
        }
        const runsOn = (html: string) =>
          [...html.matchAll(/<li id="(run-r\d+)">/gu)].map((match) => match[1]!);
        const seen: Array<string> = [];
        const visited = new Set<string>();
        let next: string | undefined = `${requirement}.html`;
        while (next !== undefined && !visited.has(next)) {
          visited.add(next);
          const html: string = pages.get(`runs/${next}`)!;
          seen.push(...runsOn(html));
          next = /<a href="([^"]+)">Older runs<\/a>/u.exec(html)?.[1];
        }
        expect(seen).toEqual(
          Array.from({ length: runs }, (_, index) => `run-r${runs - 1 - index}`),
        );
        expect(visited.size).toBe(lists.length);
        const linked = [...pages.get("index.html")!.matchAll(/href="(runs\/[^"#]+)#([^"]+)"/gu)];
        expect(linked.map((link) => link[2])).toContain(`run-r${slowest}`);
        for (const [, path, anchor] of linked) expect(runsOn(pages.get(path!)!)).toContain(anchor);
      }),
    { runs: 3 },
  ),
  "one-long-record-leaves-its-page-small-enough": property(
    { seconds: Schema.Int.check(Schema.isBetween({ minimum: 600, maximum: 1200 })) },
    ({ seconds }) =>
      Effect.sync(() => {
        const text = "&".repeat(1_100_000);
        const ordinary = candidate("r1", seconds);
        const long: Readonly<Record<string, Candidate>> = {
          title: { ...ordinary, title: text },
          place: { ...ordinary, where: text },
          run: { ...ordinary, run: "r1".repeat(550_000) },
          gap: { ...ordinary, clockGap: text },
          reason: { ...ordinary, invalid: text },
          steps: {
            ...ordinary,
            steps: Array.from({ length: 8_000 }, (_, step) => ({
              name: `Step ${step}`,
              startSeconds: step,
              seconds: 1,
              within: null,
            })),
          },
        };
        for (const [what, record] of Object.entries(long)) {
          const files = renderedFiles({
            ...boardOf([], "2027-01-01T00:00:00.000Z"),
            samples: samplesOf([candidate("r0", 60), record]),
          });
          for (const [path, html] of files)
            expect(Buffer.byteLength(html), `${path} with a long ${what}`).toBeLessThan(
              scoreboardLimits.maxSiteFileBytes / 5,
            );
          const page = new Map(files).get(`runs/${requirement}.html`)!;
          expect([...page.matchAll(/<li id="run-r/gu)]).toHaveLength(2);
          expect(page).toContain(`<span class="s">${(seconds / 60).toFixed(1)} min</span>`);
        }
        for (const alike of [
          ["a", "b"].map((end) => `r1-${"x".repeat(400)}-${end}`),
          ["r1/a", "r1-a"],
          ["r1 a", "r1/a"],
        ]) {
          const files = new Map(
            renderedFiles({
              ...boardOf([], "2027-01-01T00:00:00.000Z"),
              samples: samplesOf(alike.map((run, index) => candidate(run, 60 + index * seconds))),
            }),
          );
          const anchors = [
            ...files.get(`runs/${requirement}.html`)!.matchAll(/<li id="(run-r[^"]+)"/gu),
          ].map((match) => match[1]!);
          expect(new Set(anchors).size).toBe(2);
          const linked = [...files.get("index.html")!.matchAll(/href="runs\/[^"#]+#([^"]+)"/gu)];
          expect(new Set(linked.map((link) => link[1]))).toEqual(new Set(anchors));
        }
      }),
    { runs: 2 },
  ),
  "more-runs-than-the-store-has-pages-for": property(
    {
      runs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 })),
      slowest: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 399 })),
      maxSiteFiles: Schema.Int.check(Schema.isBetween({ minimum: 6, maximum: 12 })),
    },
    ({ runs, slowest, maxSiteFiles }) =>
      Effect.sync(() => {
        const samples = samplesOf(
          Array.from({ length: runs }, (_, index) => ({
            ...candidate(`r${index}`, index === slowest ? 900 : 60 + (index % 50)),
            startedAt: new Date(Date.UTC(2026, 10, 1) + index * 1_200_000).toISOString(),
          })),
        );
        const files = renderedFiles(
          { ...boardOf([], "2027-01-01T00:00:00.000Z"), samples },
          { maxSiteFiles, runsBytesPerPage: 8 * 1024 },
        );
        const pages = new Map(files);
        expect(files.length).toBeLessThanOrEqual(maxSiteFiles);
        const runsOn = (html: string) =>
          [...html.matchAll(/<li id="(run-r\d+)">/gu)].map((match) => match[1]!);
        const seen: Array<string> = [];
        let path = `runs/${requirement}.html`;
        for (const _ of files) {
          seen.push(...runsOn(pages.get(path)!));
          const older = /<a href="([^"]+)">Older runs<\/a>/u.exec(pages.get(path)!)?.[1];
          if (older === undefined) break;
          path = `runs/${older}`;
        }
        expect(seen).toEqual(
          Array.from({ length: seen.length }, (_, index) => `run-r${runs - 1 - index}`),
        );
        const unlisted = runs - seen.length;
        if (unlisted > 0) expect(files.length).toBe(maxSiteFiles);
        for (const [name, html] of files)
          expect(html.includes("Their records are kept in the store")).toBe(
            name === path && unlisted > 0,
          );
        if (unlisted > 0)
          expect(pages.get(path)).toContain(
            `${unlisted} older run${unlisted === 1 ? " is" : "s are"}`,
          );
        expect(pages.get(`runs/${requirement}.html`)).toContain(
          `${runs} run${runs === 1 ? "" : "s"} recorded`,
        );
        const linked = [...pages.get("index.html")!.matchAll(/href="(runs\/[^"#]+)#([^"]+)"/gu)];
        for (const [, target, anchor] of linked)
          expect(runsOn(pages.get(target!)!)).toContain(anchor);
        expect(pages.get("index.html")).not.toContain("undefined");
      }),
  ),
  "front-page-lists-stay-small-enough": property(
    {
      few: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 40 })),
      many: Schema.Int.check(Schema.isBetween({ minimum: 9_000, maximum: 12_000 })),
    },
    ({ few, many }) =>
      Effect.sync(() => {
        const rendered = (entries: number) => {
          const each = <A>(entry: (index: number, at: string) => A) =>
            Array.from({ length: entries }, (_, index) =>
              entry(index, new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString()),
            );
          const words = "words of a record ".repeat(10);
          const runUrl = (index: number) =>
            `https://forge.invalid/runs/${index}${index === entries - 1 ? "?".repeat(500_000) : ""}`;
          const board: Board = {
            ...boardOf([], "2027-01-01T00:00:00.000Z"),
            samples: samplesOf([
              ...each((index, startedAt) => ({
                ...candidate(`r${index}`, 60),
                startedAt,
                where: `place-${index}. ${words}`,
              })),
              {
                ...candidate("r-again", 60),
                startedAt: "2028-01-01T00:00:00.000Z",
                where: `place-0. ${words}`,
              },
            ]),
            events: each((index, at) => ({
              check: `event-${index}.`,
              input: words,
              first: { ...observation(0, index, "passed", true), at },
              second: {
                ...observation(1, index, "failed", true),
                at,
                run: { label: "run", url: runUrl(index) },
              },
              foundBy: "compared-runs",
              counted: true,
              why: words,
            })),
            attempts: each((index, at) => ({
              measure: "main-first-attempt-green",
              subject: `attempt-${index}.`,
              at,
              firstAttempt: true,
              setting: "real",
              detail: words,
              run: { label: "run", url: runUrl(index) },
              origin,
            })),
            outcomes: each((index, at) => ({
              kind: "no verdict",
              cause: "one cause",
              at,
              run: { label: `outcome-${index}.`, url: runUrl(index) },
              setting: "real",
              detail: "",
              origin,
            })),
          };
          return new Map(renderedFiles(board)).get("index.html")!;
        };
        const lists = ["place", "event", "attempt", "outcome"];
        const listed = (html: string, list: string) =>
          [...html.matchAll(new RegExp(`${list}-(\\d+)\\.`, "gu"))].map((match) =>
            Number(match[1]),
          );
        const short = rendered(few);
        expect(short).not.toContain("not listed, to keep this page small");
        const latestLast = (list: string, entries: number) =>
          Array.from({ length: entries }, (_, index) =>
            list === "place" ? (index + 1) % entries : index,
          );
        for (const list of lists) expect(listed(short, list), list).toEqual(latestLast(list, few));
        const long = rendered(many);
        expect(Buffer.byteLength(long)).toBeLessThan(scoreboardLimits.maxSiteFileBytes);
        for (const list of lists) {
          const shown = listed(long, list);
          expect(shown.length, list).toBeGreaterThan(100);
          expect(shown, list).toEqual(latestLast(list, many).slice(-shown.length));
          expect(long, list).toContain((many - shown.length).toLocaleString("en-US"));
        }
      }),
    { runs: 2 },
  ),
});
