import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { featureMap } from "../../../../journeys/src/features/index.ts";
import { allFeatures } from "../../../../journeys/src/implementation/entrypoints.ts";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import type {
  GatePlan,
  JourneyOutcome,
  JourneySideRun,
  PlannedJourney,
} from "../../contracts/gate.ts";
import {
  surfaceOfJourney,
  transcriptTypeOf,
  type Check,
  type ManifestPlan,
  type PairExpectation,
  clipText,
  gatePlanFile,
  manifestBounds,
  proofCodeSummaryOf,
} from "../../contracts/proof-manifest.ts";
import { evidenceBudgetBytes } from "../../contracts/gate-paths.ts";
import { proofLimits } from "../../contracts/proof-store.ts";
import { evidenceOmissions, type EvidenceKind } from "./evidence-budget.ts";

type Item = {
  readonly id: string;
  readonly feature: string;
  readonly type: string;
  readonly surface: string;
  readonly caption: string;
  readonly viewport?: string;
  readonly pair?: { readonly expected: PairExpectation };
};

type Reported = { readonly status: string; readonly detail?: string; readonly durationMs?: number };

export const findSideDirectories = (reports: string, side: "after" | "before") => {
  const found = new Map<string, string>();
  const walk = (directory: string, depth: number) => {
    if (depth > 4 || !existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = join(directory, entry.name);
      if (entry.name === side && directory.endsWith("evidence")) {
        for (const journey of readdirSync(full, { withFileTypes: true }))
          if (journey.isDirectory() && journey.name !== "run")
            found.set(journey.name, join(full, journey.name));
      } else walk(full, depth + 1);
    }
  };
  walk(reports, 0);
  return found;
};

export const pairExpectationOf = (planned: PlannedJourney, checkpoint: string): PairExpectation =>
  planned.expectedChanged.includes(checkpoint)
    ? "changed"
    : planned.newRecordings.includes(checkpoint)
      ? "new"
      : planned.harnessChanged
        ? "open"
        : "unchanged";

const boundedReasons = (reasons: ReadonlyArray<string>) => [
  ...reasons.slice(0, manifestBounds.reasons).map((reason) => clipText(reason)),
  ...(reasons.length > manifestBounds.reasons
    ? [`and ${reasons.length - manifestBounds.reasons} more reasons, in ${gatePlanFile}`]
    : []),
];

export const manifestPlanOf = (plan: GatePlan): ManifestPlan => ({
  considered: plan.journeys.considered,
  shared: boundedReasons(plan.journeys.sharedReasons),
  planned: plan.journeys.planned.map((journey) => ({
    journey: journey.id,
    expectedChanged: journey.expectedChanged,
  })),
  notAffected: plan.journeys.notAffected.length,
  proofCode: proofCodeSummaryOf(plan.proofCode),
});

const firstLines = (text: string | undefined, count: number) =>
  clipText((text ?? "").split("\n").slice(0, count).join(" ").trim());

export const assembleJourneyEvidence = (input: {
  readonly plan: GatePlan;
  readonly reports: string;
  readonly out: string;
  readonly runs: ReadonlyArray<JourneySideRun>;
  readonly checks: ReadonlyArray<Check>;
}) => {
  const after = findSideDirectories(input.reports, "after");
  const before = findSideDirectories(input.reports, "before");
  const outcomeOf = (side: "after" | "before", journey: string): JourneyOutcome | undefined =>
    input.runs
      .filter((run) => run.side === side)
      .flatMap((run) => run.outcomes)
      .find((outcome) => outcome.journey === journey);
  mkdirSync(join(input.out, "items"), { recursive: true });
  const titles = new Map<string, string>(
    allFeatures(featureMap).map((feature) => [feature.id, feature.title]),
  );
  const items: Array<Item> = [];
  const timings: Array<{ name: string; baseMs?: number; headMs: number }> = [];
  type Write = {
    readonly id: string;
    readonly journey: string;
    readonly kind: EvidenceKind;
    readonly result: Reported;
    readonly files: ReadonlyArray<readonly [string, string]>;
  };
  const writes: Array<Write> = [];
  let writingJourney = "";
  const write = (
    id: string,
    result: Reported,
    files: ReadonlyArray<readonly [string | undefined, string]>,
    kind: EvidenceKind = "screenshot",
  ) =>
    writes.push({
      id,
      journey: writingJourney,
      kind,
      result,
      files: files.flatMap(([from, to]) =>
        from !== undefined && existsSync(from) ? [[from, to] as const] : [],
      ),
    });
  const keptInOf = (directory: string | undefined) =>
    directory
      ?.split(/[\\/]/u)
      .find((segment) => /^gate-journeys-(after|before)-\d+-attempt-\d+$/u.test(segment)) ??
    "journeys";
  const quiet = new Set<string>();
  for (const planned of input.plan.journeys.planned) {
    const journey = declaredJourneys.find((candidate) => candidate.id === planned.id);
    if (journey === undefined) continue;
    writingJourney = journey.id;
    const head = outcomeOf("after", journey.id);
    const base = outcomeOf("before", journey.id);
    const headDirectory = after.get(journey.id);
    const baseDirectory = before.get(journey.id);
    if (head !== undefined && head.status !== "not-run")
      timings.push({
        name: `journey ${journey.id}`,
        ...(base === undefined || base.status === "not-run" ? {} : { baseMs: base.durationMs }),
        headMs: head.durationMs,
      });
    const headResult = (part: string): Reported | undefined =>
      head === undefined || head.status === "not-run"
        ? undefined
        : head.status === "passed"
          ? { status: "passed", durationMs: head.durationMs }
          : {
              status: "failed",
              detail: `${part}: ${firstLines(head.detail ?? "the journey failed on head", 3)}`,
              durationMs: head.durationMs,
            };
    const baseMissing =
      base === undefined || base.status !== "passed"
        ? `no before: the journey ${base === undefined ? "did not run" : base.status === "not-run" ? "did not run" : "failed"} on the base ${input.plan.commits.base.slice(0, 10)}${base?.detail === undefined ? "" : ` (${firstLines(base.detail, 2)})`}`
        : undefined;
    const surface = surfaceOfJourney(journey.surface);
    const browsed = surface === "web" || surface === "desktop" || journey.browser !== undefined;
    if (browsed)
      for (const checkpoint of journey.checkpoints) {
        const id = `${journey.id}.${checkpoint.id}`;
        items.push({
          id,
          feature: journey.feature,
          type: "screenshot-pair",
          surface: surface === "desktop" ? "desktop" : "web",
          caption: clipText(`${checkpoint.caption} (${checkpoint.behavior.split("/")[1]})`, 200),
          viewport: "1280x800",
          pair: { expected: pairExpectationOf(planned, checkpoint.id) },
        });
        const result = headResult(checkpoint.id);
        if (result === undefined) continue;
        const reached = head?.checkpoints.includes(checkpoint.id) === true;
        const settled: Reported =
          result.status === "failed"
            ? result
            : !reached
              ? { status: "failed", detail: `${checkpoint.id} was not reached` }
              : baseMissing !== undefined && base?.checkpoints.includes(checkpoint.id) !== true
                ? pairExpectationOf(planned, checkpoint.id) === "new"
                  ? {
                      ...result,
                      detail: `new in this change, so nothing earlier to compare with; ${baseMissing}`,
                    }
                  : { status: "skipped", detail: `head passed; ${baseMissing}` }
                : result;
        write(id, settled, [
          [
            headDirectory && join(headDirectory, "checkpoints", `${checkpoint.id}.png`),
            "after.png",
          ],
          [
            baseDirectory && join(baseDirectory, "checkpoints", `${checkpoint.id}.png`),
            "before.png",
          ],
          [
            headDirectory && join(headDirectory, "checkpoints", `${checkpoint.id}.aria.yml`),
            "after-tree.txt",
          ],
          [
            baseDirectory && join(baseDirectory, "checkpoints", `${checkpoint.id}.aria.yml`),
            "before-tree.txt",
          ],
        ]);
      }
    if (surface === "web") {
      items.push({
        id: `${journey.id}.video`,
        feature: journey.feature,
        type: "video",
        surface: "web",
        caption: clipText(`${journey.title}: recording`, 200),
        viewport: "1280x800",
      });
      const video = headResult("recording");
      const mp4 = headDirectory && join(headDirectory, "video.mp4");
      const hasMp4 = mp4 !== undefined && existsSync(mp4);
      if (video !== undefined)
        write(
          `${journey.id}.video`,
          video,
          [
            [
              hasMp4 ? mp4 : headDirectory && join(headDirectory, "video.webm"),
              hasMp4 ? "video.mp4" : "video.webm",
            ],
            [headDirectory && join(headDirectory, "poster.png"), "poster.png"],
          ],
          "video",
        );
      items.push({
        id: `${journey.id}.trace`,
        feature: journey.feature,
        type: "trace",
        surface: "web",
        caption: clipText(`${journey.title}: Playwright trace`, 200),
      });
      const trace = headResult("trace");
      if (trace !== undefined)
        write(
          `${journey.id}.trace`,
          trace,
          [[headDirectory && join(headDirectory, "trace.zip"), "trace.zip"]],
          "trace",
        );
    }
    const transcript = transcriptTypeOf(surface);
    if (transcript !== undefined) {
      const id = `${journey.id}.transcript`;
      items.push({
        id,
        feature: journey.feature,
        type: transcript,
        surface,
        caption: clipText(
          `${journey.title} (${journey.proves.map((behavior) => behavior.split("/")[1]).join(", ")})`,
          200,
        ),
      });
      const result = headResult("transcript");
      if (result !== undefined)
        write(
          id,
          result,
          [[headDirectory && join(headDirectory, "transcript.txt"), "transcript.txt"]],
          "transcript",
        );
    }
    const treesUnchanged = journey.checkpoints.every((checkpoint) => {
      const read = (directory: string | undefined) => {
        const file = directory && join(directory, "checkpoints", `${checkpoint.id}.aria.yml`);
        return file !== undefined && existsSync(file) ? readFileSync(file, "utf8") : undefined;
      };
      const base = read(baseDirectory);
      return base === undefined || base === read(headDirectory);
    });
    if (head?.status === "passed" && planned.expectedChanged.length === 0 && treesUnchanged)
      quiet.add(journey.id);
  }
  const omissions = new Map(
    evidenceOmissions({
      candidates: writes.map((entry) => ({
        id: entry.id,
        journey: entry.journey,
        kind: entry.kind,
        bytes: entry.files.reduce((sum, [from]) => sum + statSync(from).size, 0),
        quiet: quiet.has(entry.journey),
        keptIn: `the run's ${keptInOf(entry.files[0]?.[0] ?? after.get(entry.journey))} artifact`,
      })),
      budgetBytes: evidenceBudgetBytes,
      fileLimitBytes: proofLimits.maxFileBytes,
    }).map((omission) => [omission.id, omission]),
  );
  for (const entry of writes) {
    const directory = join(input.out, "items", entry.id);
    mkdirSync(directory, { recursive: true });
    const omission = omissions.get(entry.id);
    if (omission === undefined)
      for (const [from, to] of entry.files) copyFileSync(from, join(directory, to));
    writeFileSync(
      join(directory, "result.json"),
      `${JSON.stringify(
        omission === undefined
          ? entry.result
          : { ...entry.result, omitted: { reason: omission.reason, keptIn: omission.keptIn } },
      )}\n`,
    );
  }
  const featureIds = [...new Set(input.plan.journeys.planned.map((journey) => journey.feature))];
  const features = featureIds.map((feature) => ({
    id: feature,
    title: titles.get(feature) ?? feature,
    plannedBecause: boundedReasons([
      ...input.plan.journeys.sharedReasons,
      ...new Set(
        input.plan.journeys.planned
          .filter((journey) => journey.feature === feature)
          .flatMap((journey) => journey.because.map((reason) => `${journey.id}: ${reason}`)),
      ),
    ]),
  }));
  writeFileSync(join(input.out, "plan.json"), `${JSON.stringify({ features, items }, null, 2)}\n`);
  writeFileSync(join(input.out, "timings.json"), `${JSON.stringify(timings, null, 2)}\n`);
  writeFileSync(join(input.out, "checks.json"), `${JSON.stringify(input.checks, null, 2)}\n`);
  return { items: items.length };
};
