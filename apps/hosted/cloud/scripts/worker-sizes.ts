import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import {
  budgetedWorkers,
  localTestModules,
  unmeasuredBudgetedWorkers,
} from "../src/infrastructure/worker-build.ts";
import {
  packageOf,
  workerUploadDirectory,
  type WorkerUpload,
} from "../src/infrastructure/worker-upload.ts";
import type { Target } from "./worker-builds.ts";

class WorkerSizesFailed extends Schema.TaggedError<WorkerSizesFailed>()("WorkerSizesFailed", {
  message: Schema.String,
}) {}

const lowHeadroom = 0.05;

const growthLimit = 50_000;

const compileMs = (size: number) => Math.round((size / 1_000_000) * 40);

const recordFile = new URL("../worker-sizes.json", import.meta.url);
const recordPath = "apps/hosted/cloud/worker-sizes.json";
const recordCommand = "bun run hosted:cloud:worker-sizes --record";
const placeholder = "<why it is worth the cold-start time>";

const RecordedSize = Schema.Struct({
  bytes: Schema.Number,
  staticBytes: Schema.optionalKey(Schema.Number),
  why: Schema.NonEmptyString,
});
type RecordedSize = typeof RecordedSize.Type;

const SizeRecord = Schema.Record(Schema.String, RecordedSize);
type SizeRecord = typeof SizeRecord.Type;

const WorkerUploadSchema = Schema.Struct({
  worker: Schema.String,
  bytes: Schema.Number,
  budget: Schema.Number,
  staticBytes: Schema.optionalKey(Schema.Number),
  sources: Schema.Record(Schema.String, Schema.Number),
});

const readUploads = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (!(yield* fs.exists(directory))) return new Map<string, WorkerUpload>();
    const uploads = new Map<string, WorkerUpload>();
    for (const file of (yield* fs.readDirectory(directory)).toSorted()) {
      if (!file.endsWith(".json")) continue;
      const upload = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerUploadSchema))(
        yield* fs.readFileString(path.join(directory, file)),
      );
      uploads.set(upload.worker, upload);
    }
    return uploads;
  });

const readRecord = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(recordFile);
  if (!(yield* fs.exists(file))) return {} satisfies SizeRecord;
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SizeRecord))(
    yield* fs.readFileString(file),
  );
});

const sourceFile = (source: string) =>
  source
    .replace(/node_modules\/\.bun\/[^/]+\/node_modules\//, "node_modules/")
    .replace(/(\/dist\/server\/assets\/.+)-[\w-]{8}\.js$/, "$1.js");

const bytes = (value: number) => value.toLocaleString("en-US");
const signed = (value: number) => `${value > 0 ? "+" : ""}${bytes(value)}`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

const largest = (
  sources: Readonly<Record<string, number>>,
  key: (source: string) => string,
): ReadonlyArray<readonly [string, number]> => {
  const totals = new Map<string, number>();
  for (const [source, size] of Object.entries(sources))
    totals.set(key(source), (totals.get(key(source)) ?? 0) + size);
  return [...totals].toSorted((a, b) => b[1] - a[1]);
};

const table = (
  heading: string,
  rows: ReadonlyArray<readonly [string, number]>,
  format: (size: number) => string = signed,
) =>
  rows.length === 0
    ? []
    : [
        `| ${heading} | Bytes |`,
        "|---|---:|",
        ...rows.map(([name, size]) => `| \`${name}\` | ${format(size)} |`),
        "",
      ];

interface Measured {
  readonly worker: string;
  readonly budget: number;
  readonly bytes: number;
  readonly stages: ReadonlyArray<string>;
}

interface Growth {
  readonly worker: string;
  readonly added: number;
  readonly what: "upload" | "static imports";
}

interface Build {
  readonly stage: string;
  readonly uploads: ReadonlyMap<string, WorkerUpload>;
  readonly failures: ReadonlyArray<string>;
}

const growthOf = (upload: WorkerUpload, recorded: RecordedSize): Growth => {
  const uploaded = upload.bytes - recorded.bytes;
  const imported =
    recorded.staticBytes === undefined || upload.staticBytes === undefined
      ? 0
      : upload.staticBytes - recorded.staticBytes;
  return {
    worker: upload.worker,
    added: Math.max(uploaded, imported),
    what: imported > uploaded ? "static imports" : "upload",
  };
};

const report = (
  productionBuild: Build,
  previewBuild: Build | undefined,
  compared: SizeRecord | undefined,
  unbuilt: ReadonlyArray<string>,
  staleExcuses: ReadonlyArray<string>,
) => {
  const uploads = productionBuild.uploads;
  const record = compared ?? {};
  const failures = [...(previewBuild?.failures ?? []), ...productionBuild.failures];
  const grown = [...uploads.values()].flatMap((upload) => {
    const recorded = record[upload.worker];
    if (recorded === undefined) return [];
    const growth = growthOf(upload, recorded);
    return growth.added > growthLimit ? [growth] : [];
  });
  const unrecorded =
    compared === undefined
      ? []
      : [...uploads.keys()].filter((worker) => record[worker] === undefined);
  const gone = Object.keys(record).filter((worker) => !uploads.has(worker));
  const measured: Array<Measured> = [...uploads.values()].map((upload) => {
    const previewUpload = previewBuild?.uploads.get(upload.worker);
    const stages = [
      { stage: productionBuild.stage, bytes: upload.bytes, budget: upload.budget },
      ...(previewUpload === undefined || previewBuild === undefined
        ? []
        : [
            { stage: previewBuild.stage, bytes: previewUpload.bytes, budget: previewUpload.budget },
          ]),
    ];
    const tightest = stages.reduce((worst, current) =>
      (current.budget - current.bytes) / current.budget <
      (worst.budget - worst.bytes) / worst.budget
        ? current
        : worst,
    );
    const tightestRatio = (tightest.budget - tightest.bytes) / tightest.budget;
    return {
      worker: upload.worker,
      budget: tightest.budget,
      bytes: tightest.bytes,
      stages: stages
        .filter((entry) => (entry.budget - entry.bytes) / entry.budget === tightestRatio)
        .map((entry) => entry.stage),
    };
  });
  const over = measured.filter((worker) => worker.bytes > worker.budget);
  const low = measured.filter(
    (worker) =>
      worker.bytes <= worker.budget && worker.budget - worker.bytes < worker.budget * lowHeadroom,
  );
  const lines = [
    "## Worker upload sizes",
    "",
    compared === undefined
      ? "Built as `alchemy deploy` builds them with the apps platform off, against the budgets in " +
        "`apps/hosted/cloud/src/infrastructure/worker-build.ts`. The sizes recorded in " +
        `\`${recordPath}\` are for production's bundles with the apps platform on, so they are not compared.`
      : "Built as `alchemy deploy` builds them, against the budgets in " +
        "`apps/hosted/cloud/src/infrastructure/worker-build.ts` and the sizes recorded in " +
        `\`${recordPath}\`. Headroom is for the tighter build.`,
    "",
    previewBuild === undefined
      ? `| Worker | \`${productionBuild.stage}\` | Change from recorded | Budget | Headroom |`
      : `| Worker | \`${productionBuild.stage}\` | \`${previewBuild.stage}\` | Change from recorded | Budget | Headroom |`,
    previewBuild === undefined ? "|---|---:|---:|---:|---:|" : "|---|---:|---:|---:|---:|---:|",
  ];
  for (const worker of measured) {
    const upload = uploads.get(worker.worker);
    const recorded = record[worker.worker];
    const previewUpload = previewBuild?.uploads.get(worker.worker);
    const left = worker.budget - worker.bytes;
    const flag = left < 0 ? " **over budget**" : left < worker.budget * lowHeadroom ? " low" : "";
    const growth = grown.some((grew) => grew.worker === worker.worker) ? " **needs a record**" : "";
    lines.push(
      `| ${worker.worker} | ${upload === undefined ? "n/a" : bytes(upload.bytes)} | ` +
        (previewBuild === undefined
          ? ""
          : `${previewUpload === undefined ? "n/a" : bytes(previewUpload.bytes)} | `) +
        `${compared === undefined ? "n/a" : recorded === undefined || upload === undefined ? "not recorded" : signed(upload.bytes - recorded.bytes)}${growth} | ` +
        `${bytes(worker.budget)} | ${signed(left)} (${percent(left / worker.budget)})${flag} |`,
    );
  }
  lines.push(
    "",
    "### Static imports",
    "",
    "What each Worker's entry imports statically, which Cloudflare compiles and evaluates when an " +
      "isolate starts. A module only a dynamic `import()` loads is uploaded but waits for the " +
      "request that needs it.",
    "",
    "| Worker | Static imports | Change from recorded |",
    "|---|---:|---:|",
    ...[...uploads.values()].map((upload) => {
      const recorded = record[upload.worker]?.staticBytes;
      return (
        `| ${upload.worker} | ${upload.staticBytes === undefined ? "n/a" : bytes(upload.staticBytes)} | ` +
        `${recorded === undefined || upload.staticBytes === undefined ? "n/a" : signed(upload.staticBytes - recorded)} |`
      );
    }),
    "",
  );
  if (unbuilt.length > 0)
    lines.push(
      "### Budgeted Workers this check did not build",
      "",
      "Every Worker with an upload budget in `worker-build.ts` must be built here from " +
        "`deployableStack` (`src/infrastructure/deployable.ts`), or nothing holds it to that budget:",
      "",
      ...unbuilt.map((worker) => `- ${worker}`),
      "",
    );
  if (grown.length > 0 || unrecorded.length > 0)
    lines.push(
      `### Growth past ${bytes(growthLimit)} bytes`,
      "",
      `A Worker may grow ${bytes(growthLimit)} bytes past its recorded size, in its upload or in ` +
        `the modules its entry imports statically, about ${compileMs(growthLimit)} ms on each of ` +
        "its cold starts. More is allowed only by recording the new size with the reason it is " +
        "worth the time, in the same change:",
      "",
      ...grown.map(
        ({ worker, added, what }) =>
          `- ${worker}: ${signed(added)} bytes${what === "upload" ? "" : ` of ${what}`}, about ${compileMs(added)} ms.` +
          ` Trim it, or run \`${recordCommand} ${worker} "${placeholder}"\` with the reason.`,
      ),
      ...unrecorded.map(
        (worker) =>
          `- ${worker} has no recorded size: run \`${recordCommand} ${worker} "<what the Worker is for>"\`.`,
      ),
      "",
    );
  if (over.length > 0 || low.length > 0 || grown.length > 0)
    lines.push(
      "### Making room",
      "",
      "Cloudflare compiles and evaluates the modules a Worker's entry imports statically when an " +
        "isolate starts, on every cold request, and refuses an upload whose startup takes more than a " +
        "second of CPU. A dynamic `import()` keeps a module out of startup, but its chunk is still " +
        "uploaded and counts toward the budget. A budget is a backstop, not room to fill; one changes " +
        "only in a pull request of its own that says what the added cold-start time buys.",
      "",
      "- Move rarely used code to another Worker behind a service binding, as `dashboard`, " +
        "`formatter`, `authoring` and `mcp-server` do for the API Worker.",
      "- Serve large text or data as static assets or from storage instead of bundling it as JavaScript.",
      "- Remove duplicate copies of a package and import narrower entry points.",
      "",
    );
  for (const upload of uploads.values())
    lines.push(
      `<details><summary>${upload.worker}: largest packages</summary>`,
      "",
      ...table("Package", largest(upload.sources, packageOf).slice(0, 15), bytes),
      ...table("File", largest(upload.sources, sourceFile).slice(0, 10), bytes),
      "</details>",
      "",
    );
  if (failures.length > 0)
    lines.push("### Build failures", "", ...failures.map((failure) => `- ${failure}`), "");
  return {
    markdown: lines.join("\n"),
    over,
    low,
    grown,
    unrecorded,
    gone,
    failures,
    unbuilt,
    staleExcuses,
  };
};

const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};

const inspected = (
  stage: string,
  uploads: ReadonlyMap<string, WorkerUpload>,
  failures: ReadonlyArray<string>,
): Build => ({
  stage,
  uploads,
  failures: [
    ...failures,
    ...[...uploads.values()].flatMap((upload) =>
      Object.keys(upload.sources)
        .filter((source) =>
          localTestModules.some(([, hook]) => source.endsWith(`/infrastructure/${hook}`)),
        )
        .map(
          (source) =>
            `${stage} ${upload.worker}: uploads the local test hook ${source}, ` +
            "which only an `alchemy dev` build may bundle",
        ),
    ),
  ],
});

const coverageOf = (uploads: ReadonlyMap<string, WorkerUpload>, skip: boolean) => {
  if (skip) return { unbuilt: [] as Array<string>, staleExcuses: [] as Array<string> };
  const excused = new Set<string>(Object.keys(unmeasuredBudgetedWorkers));
  return {
    unbuilt: budgetedWorkers.filter((worker) => !uploads.has(worker) && !excused.has(worker)),
    staleExcuses: [...excused].filter((worker) => uploads.has(worker)),
  };
};

const build = (previewNumber: string | undefined, appsOff: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* path.fromFileUrl(workerUploadDirectory);
    const { buildWorkers, preview, production, productionWithAppsOff } = yield* Effect.promise(
      () => import("./worker-builds.ts"),
    );
    const measure = (target: Target) =>
      Effect.gen(function* () {
        yield* fs.remove(directory, { recursive: true, force: true });
        const failures = yield* buildWorkers(target);
        return inspected(target.stage, yield* readUploads(directory), failures);
      });
    const previewBuild =
      previewNumber === undefined ? undefined : yield* measure(preview(Number(previewNumber)));
    const productionBuild = yield* measure(appsOff ? productionWithAppsOff : production);
    return {
      preview: previewBuild,
      production: productionBuild,
      ...coverageOf(productionBuild.uploads, appsOff),
    };
  });

const recording = () => {
  const index = process.argv.indexOf("--record");
  if (index === -1) return undefined;
  return { worker: process.argv[index + 1], why: process.argv[index + 2] };
};

const writeRecord = (
  uploads: ReadonlyMap<string, WorkerUpload>,
  record: SizeRecord,
  worker: string,
  why: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const named = worker === "all" ? [...uploads.keys()] : [worker];
    const updated: Record<string, RecordedSize> = Object.fromEntries(
      Object.entries(record).filter(([name]) => uploads.has(name)),
    );
    for (const name of named) {
      const upload = uploads.get(name);
      if (upload === undefined)
        return yield* new WorkerSizesFailed({
          message: `${name} is not a Worker this check builds: ${[...uploads.keys()].join(", ")}`,
        });
      updated[name] = {
        bytes: upload.bytes,
        ...(upload.staticBytes === undefined ? {} : { staticBytes: upload.staticBytes }),
        why,
      };
    }
    const sorted = Object.fromEntries(
      Object.entries(updated).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    yield* fs.writeFileString(
      yield* path.fromFileUrl(recordFile),
      `${JSON.stringify(sorted, null, 2)}\n`,
    );
    yield* Console.log(`Recorded ${named.join(", ")} in ${recordPath}: ${why}`);
  });

const program = Effect.gen(function* () {
  const previewNumber = flag("--preview");
  if (previewNumber !== undefined && !/^[1-9][0-9]*$/.test(previewNumber))
    return yield* new WorkerSizesFailed({ message: `--preview takes a pull request number` });
  const given = flag("--uploads");
  if (given !== undefined && previewNumber !== undefined)
    return yield* new WorkerSizesFailed({
      message: "--preview builds a stage, and --uploads reads uploads already built; give one",
    });
  const appsOff = process.argv.includes("--apps-off");
  if (appsOff && (given !== undefined || previewNumber !== undefined))
    return yield* new WorkerSizesFailed({
      message:
        "--apps-off builds production with the apps platform off; it takes neither --preview nor --uploads",
    });
  const asked = recording();
  if (appsOff && asked !== undefined)
    return yield* new WorkerSizesFailed({
      message: `--apps-off builds bundles production does not deploy, so their sizes cannot be recorded; run ${recordCommand} without it`,
    });
  if (
    asked !== undefined &&
    (asked.worker === undefined ||
      asked.why === undefined ||
      asked.why.trim() === "" ||
      asked.why === placeholder)
  )
    return yield* new WorkerSizesFailed({
      message: `${recordCommand} <worker or all> "<why>": name the Worker and say why its size is worth the cold-start time`,
    });
  const built =
    given === undefined
      ? yield* build(previewNumber, appsOff)
      : yield* Effect.gen(function* () {
          const uploads = yield* readUploads(given);
          return {
            preview: undefined,
            production: inspected(given, uploads, []),
            ...coverageOf(uploads, asked === undefined),
          };
        });
  if (built.production.uploads.size === 0 && built.production.failures.length === 0)
    return yield* new WorkerSizesFailed({
      message: `No Worker uploads in ${given ?? "the build's output"}`,
    });
  if (asked?.worker !== undefined && asked.why !== undefined) {
    const overBudget = [...built.production.uploads.values()].filter(
      (upload) => upload.bytes > upload.budget,
    );
    if (
      built.production.failures.length > 0 ||
      overBudget.length > 0 ||
      built.unbuilt.length > 0 ||
      built.staleExcuses.length > 0
    ) {
      const reasons = [
        ...(built.production.failures.length > 0
          ? [`Worker builds failed: ${built.production.failures.join("; ")}`]
          : []),
        ...(overBudget.length > 0
          ? [`Over budget: ${overBudget.map((upload) => upload.worker).join(", ")}`]
          : []),
        ...built.unbuilt.map(
          (worker) =>
            `${worker} has an upload budget in src/infrastructure/worker-build.ts, but is missing from these uploads`,
        ),
        ...built.staleExcuses.map(
          (worker) =>
            `${worker} is present in these uploads; remove it from unmeasuredBudgetedWorkers in src/infrastructure/worker-build.ts`,
        ),
      ];
      return yield* new WorkerSizesFailed({
        message: `Refusing to update ${recordPath} from invalid or incomplete uploads: ${reasons.join(". ")}`,
      });
    }
    yield* writeRecord(built.production.uploads, yield* readRecord, asked.worker, asked.why);
  }
  const { markdown, over, low, grown, unrecorded, gone, failures, unbuilt, staleExcuses } = report(
    built.production,
    built.preview,
    appsOff ? undefined : yield* readRecord,
    built.unbuilt,
    built.staleExcuses,
  );
  yield* Console.log(markdown);
  const summary = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(Config.option);
  if (Option.isSome(summary)) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(summary.value, `${markdown}\n`, { flag: "a" });
  }
  for (const worker of over)
    yield* Console.log(
      `::error title=${worker.worker} Worker over its upload budget::${bytes(worker.bytes)} bytes on ${worker.stages.join(" and ")}, budget ${bytes(worker.budget)}.`,
    );
  for (const worker of low)
    yield* Console.log(
      `::warning title=${worker.worker} Worker near its upload budget::${bytes(worker.budget - worker.bytes)} bytes left on ${worker.stages.join(" and ")} (${percent((worker.budget - worker.bytes) / worker.budget)}).`,
    );
  const problems = [
    ...(failures.length > 0 ? [`Worker builds failed: ${failures.join("; ")}`] : []),
    ...(over.length > 0 ? [`Over budget: ${over.map((worker) => worker.worker).join(", ")}`] : []),
    ...grown.map(
      ({ worker, added, what }) =>
        `${worker} grew ${signed(added)} bytes${what === "upload" ? "" : ` of ${what}`} past its size in ${recordPath}, more than ${bytes(growthLimit)}; trim it, or record it with the reason: ${recordCommand} ${worker} "${placeholder}"`,
    ),
    ...unrecorded.map(
      (worker) =>
        `${worker} has no size in ${recordPath}; record it: ${recordCommand} ${worker} "<what the Worker is for>"`,
    ),
    ...gone.map(
      (worker) =>
        `${recordPath} records ${worker}, which this check no longer builds; record any Worker again to drop it`,
    ),
    ...unbuilt.map(
      (worker) =>
        `${worker} has an upload budget in src/infrastructure/worker-build.ts, but this check did not build it from deployableStack, so nothing holds it to that budget or to ${recordPath}`,
    ),
    ...staleExcuses.map(
      (worker) =>
        `${worker} is now built by deployableStack; remove it from unmeasuredBudgetedWorkers in src/infrastructure/worker-build.ts`,
    ),
  ];
  if (problems.length > 0) return yield* new WorkerSizesFailed({ message: problems.join(". ") });
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
