import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { parse } from "yaml";
import { journeys } from "../../journeys/src/journeys/index.ts";
import type { GatePlan, JourneySideRun } from "../src/contracts/gate.ts";
import { ItemResultJson } from "../src/contracts/proof-evidence.ts";
import { surfaceOfJourney } from "../src/contracts/proof-manifest.ts";
import { assembleJourneyEvidence } from "../src/implementation/gate/journey-evidence.ts";
import {
  everyTraceUpToJourneys,
  packPassedEvidence,
  roundPassed,
  traceLeftOutFile,
} from "../src/implementation/gate/passed-evidence.ts";
import declarations from "./passed-evidence.verifies.ts";

const traced = (journey: (typeof journeys)[number]) => surfaceOfJourney(journey.surface) === "web";
const web = journeys.filter(traced);
const others = journeys.filter((journey) => !traced(journey));
expect(web.length).toBeGreaterThan(everyTraceUpToJourneys);
const chosen = [...web.slice(0, 4), ...others.slice(0, 2)];
const unrun = web.slice(4, everyTraceUpToJourneys + 1);

const Move = Schema.Literals(["nothing", "changed", "new"]);
const Recording = Schema.Struct({ move: Move, mp4: Schema.Boolean, traced: Schema.Boolean });
type Recording = typeof Recording.Type;
const Recordings = Schema.Array(Recording).check(Schema.isBetweenLength(1, 6));

const roundOf = (big: boolean, recordings: ReadonlyArray<Recording>) => {
  const recordingOf = (index: number) => recordings[index % recordings.length]!;
  const plan = {
    journeys: {
      considered: journeys.length,
      sharedReasons: [],
      planned: [...chosen, ...(big ? unrun : [])].map((journey, index) => {
        const moved = journey.checkpoints.slice(0, 1).map((checkpoint) => checkpoint.id);
        return {
          id: journey.id,
          feature: journey.feature,
          surface: journey.surface,
          file: `journeys/test/${journey.id.split(".")[0]}.journey.ts`,
          because: [],
          expectedChanged: recordingOf(index).move === "changed" ? moved : [],
          newRecordings: recordingOf(index).move === "new" ? moved : [],
          harnessChanged: false,
        };
      }),
    },
  } as unknown as GatePlan;
  const run = {
    outcomes: chosen.map((journey) => ({
      journey: journey.id,
      file: "",
      status: "passed",
      durationMs: 1,
      checkpoints: journey.checkpoints.map((checkpoint) => checkpoint.id),
    })),
  } as unknown as JourneySideRun;
  const files: Array<readonly [string, string]> = [
    ["report.json", "{}"],
    ["logs/journeys-after-run.log", "ran"],
    ["evidence/after/run/run.json", "{}"],
    ["evidence/after/hosted/npm-registry/package.tgz", "package"],
  ];
  for (const [index, journey] of chosen.entries()) {
    const at = (name: string) => `evidence/after/${journey.id}/${name}`;
    for (const checkpoint of journey.checkpoints)
      files.push(
        [at(`checkpoints/${checkpoint.id}.png`), `png ${checkpoint.id}`],
        [at(`checkpoints/${checkpoint.id}.aria.yml`), `tree ${checkpoint.id}`],
      );
    files.push(
      [at("poster.png"), `poster ${journey.id}`],
      [at("transcript.txt"), `transcript ${journey.id}`],
      [at("video.webm"), `webm ${journey.id}`],
      [at("npm-registry/package.tgz"), "package"],
      [at("desktop/window.zip"), "window"],
    );
    if (recordingOf(index).mp4) files.push([at("video.mp4"), `mp4 ${journey.id}`]);
    if (recordingOf(index).traced) files.push([at("trace.zip"), `trace ${journey.id}`]);
  }
  return { recordingOf, plan, run, files };
};

const inFolder = <A>(use: (root: string) => A) => {
  const root = mkdtempSync(join(tmpdir(), "passed-evidence-"));
  try {
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const write = (directory: string, files: ReadonlyArray<readonly [string, string]>) => {
  for (const [name, text] of files) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), text);
  }
};

const proofOf = (root: string, reports: string, round: ReturnType<typeof roundOf>) => {
  const out = join(root, `proof-of-${reports}`);
  assembleJourneyEvidence({
    plan: round.plan,
    reports: join(root, reports),
    out,
    runs: [round.run],
    checks: [],
  });
  const items = new Map(
    readdirSync(join(out, "items")).map((id) => {
      const directory = join(out, "items", id);
      const result = Schema.decodeUnknownSync(ItemResultJson)(
        readFileSync(join(directory, "result.json"), "utf8"),
      );
      const files = Object.fromEntries(
        readdirSync(directory)
          .filter((name) => name !== "result.json")
          .toSorted()
          .map((name) => [name, readFileSync(join(directory, name), "utf8")]),
      );
      return [id, { result, files }] as const;
    }),
  );
  return { plan: readFileSync(join(out, "plan.json"), "utf8"), items };
};

const machine = "gate-journeys-after-0-attempt-1";

tests(declarations, {
  "passed-round-proof-is-the-same": property(
    { big: Schema.Boolean, recordings: Recordings },
    ({ big, recordings }) =>
      Effect.sync(() =>
        inFolder((root) => {
          const round = roundOf(big, recordings);
          write(join(root, "all", machine), round.files);
          packPassedEvidence({
            from: join(root, "all", machine),
            to: join(root, "sent", machine),
            plan: round.plan,
          });
          const sentFiles = readdirSync(join(root, "sent"), { recursive: true }).map(String);
          expect(sentFiles.filter((name) => /\.tgz$|desktop/u.test(name))).toEqual([]);
          expect(existsSync(join(root, "sent", machine, "report.json"))).toBe(true);
          const all = proofOf(root, "all", round);
          const sent = proofOf(root, "sent", round);
          expect(sent.plan).toBe(all.plan);
          expect([...sent.items.keys()]).toEqual([...all.items.keys()]);
          const leftOut = new Set(
            chosen.flatMap((journey, index) =>
              big &&
              traced(journey) &&
              round.recordingOf(index).traced &&
              round.recordingOf(index).move === "nothing"
                ? [`${journey.id}.trace`]
                : [],
            ),
          );
          for (const [id, item] of sent.items) {
            if (!leftOut.has(id)) {
              expect(item).toEqual(all.items.get(id));
              continue;
            }
            expect(item.files).toEqual({});
            expect(item.result.status).toBe("passed");
            expect(item.result.omitted?.reason).toMatch(/^on purpose/u);
            expect(item.result.omitted?.keptIn).toContain(
              `bun run journeys journeys/test/${id.split(".")[0]}.journey.ts --journey ${id.replace(/\.trace$/u, "")}`,
            );
          }
        }),
      ),
  ),
  "lost-trace-is-still-missing": property(
    {
      big: Schema.Boolean,
      recordings: Recordings,
      lostOnTheWay: Schema.Boolean,
      strayMarker: Schema.Boolean,
    },
    ({ big, recordings, lostOnTheWay, strayMarker }) =>
      Effect.sync(() =>
        inFolder((root) => {
          const round = roundOf(
            big,
            recordings.map((recording) => ({ ...recording, traced: lostOnTheWay })),
          );
          write(join(root, "all", machine), round.files);
          if (strayMarker)
            write(
              join(root, "all", machine),
              chosen.map((journey) => [
                `evidence/after/${journey.id}/${traceLeftOutFile}`,
                "trace.zip: 9 bytes, left out",
              ]),
            );
          packPassedEvidence({
            from: join(root, "all", machine),
            to: join(root, "sent", machine),
            plan: round.plan,
          });
          const results = join(root, "sent", machine, "evidence", "after");
          for (const journey of chosen) {
            if (!lostOnTheWay)
              expect(existsSync(join(results, journey.id, traceLeftOutFile))).toBe(false);
            rmSync(join(results, journey.id, "trace.zip"), { force: true });
            if (lostOnTheWay) {
              const marker = join(results, journey.id, traceLeftOutFile);
              if (strayMarker) write(join(results, journey.id), [[traceLeftOutFile, ""]]);
              else rmSync(marker, { force: true });
            }
          }
          const sent = proofOf(root, "sent", round);
          for (const journey of chosen.filter(traced)) {
            const item = sent.items.get(`${journey.id}.trace`);
            expect(item?.result.status).toBe("passed");
            expect(item?.result.omitted).toBeUndefined();
            expect(item?.files).toEqual({});
          }
        }),
      ),
  ),
  "failed-round-sends-everything": property(
    {
      verdict: Schema.Literals(["pass", "fail"]),
      statuses: Schema.Array(Schema.Literals(["passed", "failed", "not-run"])).check(
        Schema.isBetweenLength(0, 5),
      ),
    },
    ({ verdict, statuses }) =>
      Effect.sync(() => {
        const run = {
          outcomes: statuses.map((status) => ({ status })),
        } as unknown as JourneySideRun;
        expect(roundPassed({ verdict, journeys: [run] })).toBe(
          verdict === "pass" && statuses.every((status) => status === "passed"),
        );
        const workflow = parse(
          readFileSync(new URL("../../.github/workflows/proof.yml", import.meta.url), "utf8"),
        ) as {
          jobs: {
            journeys: { steps: Array<{ id?: string; if?: string; with?: Record<string, string> }> };
          };
        };
        const steps = workflow.jobs.journeys.steps;
        const upload = steps.find((step) => step.with?.name?.startsWith("evidence-journeys-"));
        expect(steps.some((step) => step.id === "journeys")).toBe(true);
        expect(upload?.if).toBe("always()");
        expect(upload?.with?.path).toBe(
          "${{ job.status == 'success' && steps.journeys.outputs.evidence || format('{0}/gate/journeys-after-{1}', runner.temp, matrix.shard.index) }}",
        );
        expect(upload?.with?.["retention-days"]).toBe(
          "${{ job.status == 'success' && steps.journeys.outputs.evidence-days || 7 }}",
        );
      }),
  ),
});
