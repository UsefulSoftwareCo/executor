import { Schema } from "effect";

export const workerDeathsFile = "cloud-worker-deaths.json";

export const WorkerDeath = Schema.Struct({
  worker: Schema.String,
  atMs: Schema.Number,
  ended: Schema.Literals(["replaced", "stopped"]),
  exit: Schema.String,
  tail: Schema.Array(Schema.String),
});
export type WorkerDeath = typeof WorkerDeath.Type;
export const WorkerDeathsJson = Schema.fromJsonString(Schema.Array(WorkerDeath));

const replaced =
  /The Workers runtime for "([^"]+)" exited unexpectedly \(exit code ([^,]+), signal ([^)]+)\); starting a replacement on the same ports\./u;
const stopped =
  /The Workers runtime for "([^"]+)" (stopped after \d+ restarts within 60 seconds|could not be restarted: .*$)/u;
const logHeader = /^\[\d\d:\d\d:\d\d\.\d{3}\] [A-Z]+ \(#\d+\):/u;
const otherSource = /^\[[^\]\s]+\] /u;
const tailLines = 12;
const lineLength = 300;

const outOfMemory = /out of memory|heap limit|Allocation failed|OOM/iu;

export const workerDeathReason = (death: WorkerDeath) => {
  const memory = death.tail.findLast((line) => outOfMemory.test(line));
  const last = memory ?? death.tail.at(-1);
  return `${death.ended === "stopped" ? `${death.exit}; it was not replaced` : death.exit}${last === undefined ? "" : `; its last line: ${last.slice(0, 200)}`}`;
};

export const workerDeathWatch = () => {
  const deaths: Array<WorkerDeath> = [];
  let collecting: number | undefined;
  const observe = (line: string, atMs: number) => {
    const death = replaced.exec(line);
    if (death !== null) {
      deaths.push({
        worker: death[1]!,
        atMs,
        ended: "replaced",
        exit: `exit code ${death[2]}, signal ${death[3]}`,
        tail: [],
      });
      collecting = deaths.length - 1;
      return true;
    }
    const end = stopped.exec(line);
    if (end !== null) {
      deaths.push({ worker: end[1]!, atMs, ended: "stopped", exit: end[2]!, tail: [] });
      collecting = undefined;
      return true;
    }
    if (logHeader.test(line)) {
      collecting = undefined;
      return false;
    }
    if (collecting === undefined || otherSource.test(line) || line.trim() === "") return false;
    const current = deaths[collecting]!;
    deaths[collecting] = {
      ...current,
      tail: [...current.tail, line.trim().slice(0, lineLength)].slice(-tailLines),
    };
    return true;
  };
  return { observe, deaths: (): ReadonlyArray<WorkerDeath> => [...deaths] };
};

export const workerDeathsDuring = (
  deaths: ReadonlyArray<WorkerDeath>,
  before: number | undefined,
) => deaths.filter((death) => before === undefined || death.atMs < before);

export const workerDeathLine = (death: WorkerDeath, running: ReadonlyArray<string>) =>
  `Cloud's ${death.worker} died during this run (${workerDeathReason(death)}) at ${new Date(death.atMs).toISOString()}; ${running.length === 0 ? "no journey was running" : `these journeys were running: ${running.join(", ")}`}`;
