import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { evidenceSubdirectory } from "../../../../lab/src/contracts/journey.ts";
import type { GatePlan, GateReport, PlannedJourney } from "../../contracts/gate.ts";

export const everyTraceUpToJourneys = 40;
export const passedEvidenceDays = 1;
export const traceFile = "trace.zip";
export const traceLeftOutFile = "trace.left-out.txt";
const smallTextBytes = 4 * 1024 * 1024;

export const keepsPassedTrace = (plan: GatePlan, journey: PlannedJourney) =>
  plan.journeys.planned.length <= everyTraceUpToJourneys ||
  journey.expectedChanged.length > 0 ||
  journey.newRecordings.length > 0;

export const traceLeftOut = (journey: PlannedJourney) => ({
  reason: `on purpose, because the journey passed and the change moved none of its recordings (traces are kept for a journey that failed or whose recordings changed, and for every journey when a change plans ${everyTraceUpToJourneys} or fewer)`,
  keptIn: `no artifact: to record one, run bun run journeys ${journey.file} --journey ${journey.id}, which writes ${traceFile} to its evidence folder`,
});

export const roundPassed = (report: Pick<GateReport, "verdict" | "journeys">) =>
  report.verdict === "pass" &&
  (report.journeys ?? []).every((run) =>
    run.outcomes.every((outcome) => outcome.status === "passed"),
  );

const leftOutNote = (bytes: number) =>
  `${traceFile}: ${bytes} bytes, left out of a passed round's evidence\n`;

export const traceWasLeftOut = (directory: string) => {
  const marker = join(directory, traceLeftOutFile);
  if (existsSync(join(directory, traceFile)) || !existsSync(marker)) return false;
  const text = readFileSync(marker, "utf8");
  const bytes = Number(/^trace\.zip: ([1-9][0-9]*) bytes/u.exec(text)?.[1] ?? 0);
  return bytes > 0 && text === leftOutNote(bytes);
};

const filesUnder = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .map((file) => file.replaceAll("\\", "/"));

const readByProof = /^(?:checkpoints\/[^/]+\.(?:png|aria\.yml)|poster\.png|transcript\.txt)$/u;

export const packPassedEvidence = (input: {
  readonly from: string;
  readonly to: string;
  readonly plan: GatePlan;
}) => {
  mkdirSync(input.to, { recursive: true });
  const planned = new Map(input.plan.journeys.planned.map((journey) => [journey.id, journey]));
  const results = `evidence/${evidenceSubdirectory}/`;
  for (const file of filesUnder(input.from)) {
    if (basename(file) === traceLeftOutFile) continue;
    const [id = "", ...rest] = file.startsWith(results)
      ? file.slice(results.length).split("/")
      : [];
    const journey = planned.get(id);
    const name = rest.join("/");
    const source = join(input.from, file);
    if (journey !== undefined && name === traceFile && !keepsPassedTrace(input.plan, journey)) {
      const bytes = statSync(source).size;
      if (bytes === 0) continue;
      const marker = join(input.to, dirname(file), traceLeftOutFile);
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(marker, leftOutNote(bytes));
      continue;
    }
    const kept =
      file === "report.json" ||
      (journey !== undefined &&
        (readByProof.test(name) ||
          name === traceFile ||
          name === "video.mp4" ||
          (name === "video.webm" && !existsSync(join(dirname(source), "video.mp4"))))) ||
      (/\.(?:json|log|txt|yml)$/u.test(file) && statSync(source).size <= smallTextBytes);
    if (!kept) continue;
    mkdirSync(dirname(join(input.to, file)), { recursive: true });
    copyFileSync(source, join(input.to, file));
  }
};
