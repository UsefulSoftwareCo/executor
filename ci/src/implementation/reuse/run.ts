import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { begin, forgetResult, recordResult, reuseStore } from "./results.ts";
import { startRecording } from "./recording.ts";
import { steps } from "./steps.ts";
import { startTrace } from "./trace.ts";

const root = process.cwd();
const step = steps.get(process.argv[2] ?? "");
if (step === undefined) throw new Error(`No step ${process.argv[2]}.`);
const place = { root, store: reuseStore() };
await forgetResult(place, step.id);

const started = await begin(place);
const trace = startTrace();
const reported = new Set<string>();
const made = new Map<string, string>();
startRecording({
  read: (paths) => {
    for (const path of paths) reported.add(path);
  },
  made: (name, content) => made.set(name, createHash("sha256").update(content).digest("hex")),
});
let finished = false;

process.once("beforeExit", () => {
  trace.stop();
  if (!finished || (process.exitCode !== undefined && process.exitCode !== 0)) return;
  const other = [...trace.programs];
  void (
    other.length > 0
      ? Promise.resolve(`it started ${other.join(", ")}`)
      : recordResult(place, {
          step: step.id,
          started,
          reads: {
            files: [...trace.files, ...reported],
            absent: trace.absent,
            directories: trace.directories,
            settings: trace.settings,
            written: trace.written,
            derived: step.derived,
          },
          outputs: step.outputs,
          made,
          text: "",
        })
  ).then((done) => {
    if (typeof done === "string")
      console.log(`${step.id} ran in full and is not kept for reuse: ${done}.`);
  });
});

process.chdir(join(root, step.directory));
await import(pathToFileURL(join(root, step.entry)).href);
finished = true;
