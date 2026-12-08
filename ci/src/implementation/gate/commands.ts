import { createHash } from "node:crypto";
import { journeys as declaredJourneys } from "../../../../journeys/src/journeys/index.ts";
import { admissionFileSeparator, journeyFileOf } from "../../contracts/gate-paths.ts";
import { networkProblem, readNetwork, watchedInsideNamespace } from "./namespace.ts";
import { availableParallelism } from "node:os";
import {
  Clock,
  Config,
  Console,
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  AdmissionUnitResultJson,
  AdmissionKind,
  GatePlanJson,
  GateReportJson,
  JourneySide,
  MachineGroup,
  StepId,
  gateReportVersion,
  type AdmissionUnitResult,
  type AdmissionResult,
  type GatePlan,
  type GateReport,
  type StepResult,
} from "../../contracts/gate.ts";
import {
  admissionMatrix,
  cellOfSlot,
  cellParallelism,
  cellWords,
  describeCell,
  journeyAdmissionMatrix,
  journeyCellParallelism,
  unitDeadlineMs,
  withoutColours,
} from "../../contracts/admission.ts";
import {
  admissionMachineCpus,
  awaitedUnitsEndByMs,
  isProofCode,
  verdictTargetMs,
} from "../../contracts/gate-paths.ts";
import {
  attemptClockVariable,
  attemptOf,
  clockEndsAtMs,
  clockWords,
  handedClockOf,
} from "./attempt-clock.ts";
import { handRunOf, insideGitWorkTree } from "./hand-run.ts";
import { testChangeRelation } from "./change-relation.ts";
import { totalmem } from "node:os";
const memoryRefusalsOf = (count: number) => (count === 1 ? "1 run" : `${count} runs`);
import {
  finishedUnitCount,
  finishedUnitKey,
  parseFinishedUnitKey,
  journeyBatchUnits,
  journeyBudgetOf,
  journeyCostKey,
  harnessCheckPrefix,
  journeyRecordKey,
  harnessFileRecordKey,
  harnessMemberKey,
  isHarnessFileUnit,
  productStartKey,
  productStartsFile,
  productsOfUnit,
  recordProductStarts,
  machineHistoryFile,
  journeyStepsOf,
  finishedUnitsFile,
  runCostKey,
  tooBigCosts,
  testTimesFile,
  unitBudgetOf,
} from "./plan.ts";
import { clipText, CommitSha, ContractDiff, type Check } from "../../contracts/proof-manifest.ts";
import { buildBundle } from "../proof-build.ts";
import { contractDiff, git } from "../proof-git.ts";
import {
  evidenceNotStoredDescription,
  evidenceNotStoredDetail,
  markNoVerdict,
  markPending,
  notStoredStatusFile,
  publishGateBundle,
} from "../proof-publish.ts";
import { localContext, resolveCommits, type ForgeContext } from "./forge.ts";
import {
  githubAnnotation,
  githubContext,
  githubGroup,
  githubOutputs,
  githubSummary,
  githubTimeline,
  isGithubActions,
  jobErrorOf,
} from "./forge-github.ts";
import { testRoots, workingTree, workspaceGraph } from "./inputs.ts";
import { assembleJourneyEvidence, manifestPlanOf, pairExpectationOf } from "./journey-evidence.ts";
import {
  type AdmissionRun,
  journeyStepId,
  journeyStepResult,
  runJourneyAdmissionCell,
  runJourneySide,
  runLogged,
  sideTitle,
  tailOf,
} from "./journeys.ts";
import { makeKnownStore } from "./known.ts";
import { noVerdictTitles } from "../../contracts/verdict.ts";
import { noVerdictStatusOf } from "../proof-comment.ts";
import { measuredMachineCosts, recordMachineRun, type MachineHistory } from "./machine-costs.ts";
import { noVerdictMessage, noVerdictOf, type MissingMachine } from "./no-verdict.ts";
import {
  blocks,
  inputsNoteOf,
  lateCause,
  manifestGateOf,
  renderMarkdown,
  renderText,
  stepPassed,
  verdictOf,
} from "./report.ts";
import { runSteps } from "./run.ts";
import { flakeEventOf, renderFlakeEvent, type FlakeEvent } from "./watch.ts";
import { gateSteps, stepsOfGroup } from "./steps.ts";

const ContractDiffJson = Schema.fromJsonString(ContractDiff);

const output = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(ChildProcess.make(command, [...args]));
    return (yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString)).trim();
  }).pipe(Effect.scoped);

const platformOf = Effect.gen(function* () {
  return {
    os: process.platform,
    arch: process.arch,
    node: process.versions.node,
    bun: yield* output("bun", ["--version"]).pipe(Effect.catch(() => Effect.succeed("none"))),
    cpus: availableParallelism(),
  };
});

const forgeContext = (root: string, baseRef: string) =>
  Effect.gen(function* () {
    return (yield* isGithubActions) ? yield* githubContext : yield* localContext(root, baseRef);
  });

const changedFiles = (root: string, base: string, head: string) =>
  git(root, ["diff", "--name-only", "--no-renames", `${base}...${head}`]).pipe(
    Effect.map((out) => out.split("\n").filter((line) => line !== "")),
  );

const prepare = (root: string, baseRef: string) =>
  Effect.gen(function* () {
    const context = yield* forgeContext(root, baseRef);
    const commits = yield* resolveCommits(root, context);
    const changed = yield* changedFiles(root, commits.base, commits.head);
    const proofPaths = changed.filter(isProofCode);
    return {
      context,
      commits,
      tree: yield* workingTree(root),
      platform: yield* platformOf,
      proofCode: { touched: proofPaths.length > 0, paths: proofPaths },
    };
  });

type Prepared = Effect.Success<ReturnType<typeof prepare>>;

const readPlan = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* Schema.decodeUnknownEffect(GatePlanJson)(yield* fs.readFileString(file));
  });

const checkPlanCommits = (plan: GatePlan, prepared: Prepared) =>
  Effect.gen(function* () {
    const same =
      plan.commits.head === prepared.commits.head &&
      plan.commits.base === prepared.commits.base &&
      plan.commits.tested === prepared.commits.tested;
    if (!same)
      return yield* Effect.fail(
        new Error(
          `The plan was made for head ${plan.commits.head.slice(0, 10)} base ${plan.commits.base.slice(0, 10)}, but this machine resolved head ${prepared.commits.head.slice(0, 10)} base ${prepared.commits.base.slice(0, 10)}. The plan and the gate must agree on what is tested.`,
        ),
      );
  });

const writeReport = (directory: string, report: GateReport) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.writeFileString(
      path.join(directory, "report.json"),
      Schema.encodeSync(GateReportJson)(report),
    );
  });

const announce = (report: GateReport, github: boolean) =>
  Effect.gen(function* () {
    yield* Console.log(renderText(report));
    if (!github) return;
    for (const step of report.steps.filter((candidate) => !stepPassed(candidate))) {
      const message = step.next ?? step.reproduce;
      yield* Console.log(
        blocks(step)
          ? githubAnnotation(`gate: ${step.title}`, message)
          : `::warning title=${`gate: ${step.title}`.replaceAll(":", "%3A")}::${message.replaceAll("\n", "%0A")}`,
      );
      if (step.tail !== undefined)
        yield* Console.log(githubGroup(`${step.title}: last lines`, step.tail));
    }
    for (const failure of report.tests?.failures ?? [])
      yield* Console.log(
        githubAnnotation(`test ${failure.file}`, `${failure.name}\nreplay: ${failure.replay}`),
      );
    yield* githubSummary(renderMarkdown(report));
    yield* githubOutputs({ verdict: report.verdict });
  });

const sharedFlags = {
  known: Flag.String("known").pipe(Flag.withDefault(".gate/known")),
  out: Flag.String("out").pipe(Flag.withDefault(".gate/out")),
  baseRef: Flag.String("base-ref").pipe(Flag.withDefault("origin/main")),
};

export const proofStatusPostedFile = "proof-status-posted";

export const evidenceIncompleteLine = (names: ReadonlyArray<string>) =>
  `GitHub could not return the evidence of ${names.length} journey machine${names.length === 1 ? "" : "s"} (${names.join(", ")}), each after its own retries and a second pass; the proof is stored with every other machine's evidence, and the journeys of these machines show as evidence missing.`;

const rerunNote = (attempt: number) =>
  attempt <= 1
    ? ""
    : ` This is attempt ${attempt}, and every report artifact is named for the attempt that made it, so only jobs that ran in this attempt report into it. After "re-run failed jobs" the jobs that had passed did not run again: use "re-run all jobs".`;

const markProofPending = (context: ForgeContext, head: string) =>
  Effect.gen(function* () {
    const subject = context.subject;
    const run = context.run;
    if (subject === undefined || run === undefined) return;
    const token = yield* Config.Redacted("GITHUB_TOKEN").pipe(Config.option);
    if (Option.isNone(token)) return;
    yield* markPending({
      subject,
      head,
      runUrl: run.url,
      access: {
        repository: yield* Config.NonEmptyString("GITHUB_REPOSITORY"),
        token: token.value,
        apiUrl: yield* Config.NonEmptyString("GITHUB_API_URL").pipe(
          Config.withDefault("https://api.github.com"),
        ),
      },
    }).pipe(
      Effect.catch((error) =>
        Console.log(
          `::warning title=The proof was not marked pending::${error.message.replaceAll("\n", " ")}`,
        ),
      ),
    );
  });

const baseReport = (prepared: Prepared, startedIso: string, startedAt: number) =>
  Effect.gen(function* () {
    return {
      schema: gateReportVersion,
      commits: prepared.commits,
      tree: prepared.tree,
      ...(prepared.context.run === undefined ? {} : { run: prepared.context.run }),
      platform: prepared.platform,
      startedAt: startedIso,
      totalMs: (yield* Clock.currentTimeMillis) - startedAt,
      proofCode: prepared.proofCode,
    } as const;
  });

const run = Command.make(
  "run",
  {
    ...sharedFlags,
    group: Flag.Literals("group", MachineGroup.literals).pipe(Flag.optional),
    pending: Flag.Boolean("mark-pending").pipe(Flag.withDefault(false)),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = path.resolve(".");
      const startedAt = yield* Clock.currentTimeMillis;
      const startedIso = DateTime.formatIso(yield* DateTime.now);
      const out = path.resolve(flags.out);
      yield* fs.remove(out, { recursive: true, force: true });
      const prepared = yield* prepare(root, flags.baseRef);
      const group = Option.getOrUndefined(flags.group);
      if (flags.pending)
        yield* Effect.forkDetach(markProofPending(prepared.context, prepared.commits.head));
      const known = yield* makeKnownStore(path.resolve(flags.known));
      const [graph, roots] = yield* Effect.all([workspaceGraph(root), testRoots(root)]);
      yield* Console.log(
        `gate: ${prepared.commits.tested.slice(0, 10)} tree ${prepared.tree.slice(0, 10)} on ${prepared.platform.os}/${prepared.platform.arch} ${prepared.platform.cpus} CPUs${group === undefined ? "" : `, group ${group}`}`,
      );
      if (prepared.proofCode.touched)
        yield* Console.log(
          `gate: !! this change touches the code that produces proof: ${prepared.proofCode.paths.join(", ")}`,
        );
      const ran = yield* runSteps({
        root,
        outDirectory: out,
        steps: stepsOfGroup(group),
        known,
        tree: prepared.tree,
        commit: prepared.commits.tested,
        runUrl: prepared.context.run?.url,
        platform: prepared.platform,
        graph,
        testRoots: roots,
        startedAt,
      });
      if (group !== "tests") {
        const diff = yield* contractDiff(
          root,
          prepared.commits.base,
          prepared.commits.head,
          "surface",
        );
        yield* fs.makeDirectory(out, { recursive: true });
        yield* fs.writeFileString(
          path.join(out, "contract-diff.json"),
          Schema.encodeSync(ContractDiffJson)(diff),
        );
      }
      const partial = {
        steps: ran.steps,
        ...(ran.tests === undefined ? {} : { tests: ran.tests }),
      };
      const report: GateReport = {
        ...(yield* baseReport(prepared, startedIso, startedAt)),
        ...(group === undefined ? {} : { group }),
        ...partial,
        verdict: verdictOf(partial),
      };
      yield* writeReport(out, report);
      yield* announce(report, yield* isGithubActions);
      if (report.verdict === "fail") process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Run the gate's steps for this commit, reusing every result whose inputs are unchanged.",
  ),
);

const watch = Command.make(
  "watch",
  {
    ...sharedFlags,
    group: Flag.Literals("group", MachineGroup.literals).pipe(Flag.optional),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = path.resolve(".");
      const startedAt = yield* Clock.currentTimeMillis;
      const out = path.resolve(flags.out);
      yield* fs.remove(out, { recursive: true, force: true });
      yield* fs.makeDirectory(out, { recursive: true });
      const prepared = yield* prepare(root, flags.baseRef);
      const group = Option.getOrUndefined(flags.group);
      const recorded = yield* makeKnownStore(path.resolve(flags.known));
      const fresh = yield* makeKnownStore(path.join(out, "fresh-known"));
      const [graph, roots] = yield* Effect.all([workspaceGraph(root), testRoots(root)]);
      yield* Console.log(
        `gate watch: running every step for ${prepared.commits.tested.slice(0, 10)} (tree ${prepared.tree.slice(0, 10)}) without known results, then comparing with what was recorded`,
      );
      const ran = yield* runSteps({
        root,
        outDirectory: out,
        steps: stepsOfGroup(group),
        known: fresh,
        tree: prepared.tree,
        commit: prepared.commits.tested,
        runUrl: prepared.context.run?.url,
        platform: prepared.platform,
        graph,
        testRoots: roots,
        startedAt,
      });
      const observedAt = DateTime.formatIso(yield* DateTime.now);
      const events: Array<FlakeEvent> = [];
      let compared = 0;
      for (const step of ran.steps) {
        const record = yield* recorded.exact(step.id, step.inputs.key);
        if (Option.isNone(record)) continue;
        compared += 1;
        const event = flakeEventOf({
          commit: prepared.commits.tested,
          tree: prepared.tree,
          step,
          observedTests: step.id === "test" ? ran.tests : undefined,
          recorded: record.value,
          runUrl: prepared.context.run?.url,
          observedAt,
        });
        if (event !== undefined) events.push(event);
      }
      yield* fs.writeFileString(
        path.join(out, "flake-events.jsonl"),
        events.map((event) => `${JSON.stringify(event)}\n`).join(""),
      );
      const summary = [
        `gate watch: ${ran.steps.length} steps ran, ${compared} had a recorded result for the same inputs, ${events.length} disagreed`,
        ...ran.steps.flatMap((step) =>
          step.network === undefined
            ? []
            : [
                `gate watch: ${step.title} ran ${step.network.mode === "isolated" ? "with loopback only" : "WITH a network"} (${step.network.how}); ${step.network.attempts.length} attempts to reach further`,
              ],
        ),
        ...events.map(renderFlakeEvent),
      ].join("\n");
      yield* Console.log(summary);
      if (yield* isGithubActions) {
        for (const event of events)
          yield* Console.log(githubAnnotation(`flaky: ${event.step}`, renderFlakeEvent(event)));
        yield* githubSummary(`### Flake watch\n\n\`\`\`\n${summary}\n\`\`\``);
      }
      if (events.length > 0) process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Run every step without known results and record each outcome that disagrees with the result recorded for the same inputs: the event the never-flaky requirement counts.",
  ),
);

const journeysCommand = Command.make(
  "journeys",
  {
    ...sharedFlags,
    plan: Flag.String("plan"),
    side: Flag.Literals("side", JourneySide.literals),
    shard: Flag.Int("shard").pipe(Flag.withDefault(0)),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = path.resolve(".");
      const startedAt = yield* Clock.currentTimeMillis;
      const startedIso = DateTime.formatIso(yield* DateTime.now);
      const out = path.resolve(flags.out);
      yield* fs.remove(out, { recursive: true, force: true });
      const prepared = yield* prepare(root, flags.baseRef);
      const plan = yield* readPlan(path.resolve(flags.plan));
      yield* checkPlanCommits(plan, prepared);
      const done = yield* runJourneySide({
        root,
        plan,
        side: flags.side,
        shard: flags.shard,
        out,
      });
      if (flags.side === "after")
        for (const outcome of done.sideRun.outcomes) {
          const directory = path.join(out, "evidence", "after", outcome.journey);
          const webm = path.join(directory, "video.webm");
          if (!(yield* fs.exists(webm))) continue;
          const code = yield* runLogged(
            root,
            "ffmpeg",
            [
              "-loglevel",
              "error",
              "-y",
              "-i",
              webm,
              "-c:v",
              "libx264",
              "-pix_fmt",
              "yuv420p",
              "-movflags",
              "+faststart",
              path.join(directory, "video.mp4"),
            ],
            path.join(out, "logs", "ffmpeg.log"),
          );
          if (code !== 0)
            yield* Console.log(
              `gate: ffmpeg could not make an MP4 of ${outcome.journey} (exit ${code}); the proof keeps the WebM, which some phones do not play`,
            );
        }
      const read = (file: string) =>
        fs
          .exists(file)
          .pipe(
            Effect.flatMap((exists) => (exists ? fs.readFileString(file) : Effect.succeed(""))),
          );
      const step = journeyStepResult({
        run: done.sideRun,
        buildCode: done.buildCode,
        runCode: done.runCode,
        startedAtMs: 0,
        buildTail: tailOf(yield* read(done.buildLog)),
        runTail: tailOf(yield* read(done.runLog)),
        key: prepared.tree,
        newJourneys: new Set(
          plan.journeys.planned
            .filter(
              (journey) => journey.newRecordings.length > 0 && journey.expectedChanged.length === 0,
            )
            .map((journey) => journey.id),
        ),
      });
      const report: GateReport = {
        ...(yield* baseReport(prepared, startedIso, startedAt)),
        group: "journeys",
        steps: [step],
        journeys: [done.sideRun],
        verdict: flags.side === "before" || stepPassed(step) ? "pass" : "fail",
      };
      yield* writeReport(out, report);
      yield* announce(report, yield* isGithubActions);
      if (report.verdict === "fail") process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Build one side (head or base) and run this machine's planned journeys on it, in the pinned browser image.",
  ),
);

export const admissionUnitCommand = (input: {
  readonly kind: AdmissionKind;
  readonly file: string;
  readonly cell: number | string;
  readonly runs: number;
  readonly seed?: number;
  readonly journey?: string;
}) =>
  `bun run ci gate admission --kind ${input.kind} --file ${input.file}${input.journey === undefined ? "" : ` --members ${input.journey}`} --cell ${input.cell} --runs ${input.runs}${input.seed === undefined ? "" : ` --seed ${input.seed}`}`;

const reproduceWhere =
  "as the gate runs it: inside the loopback-only namespace (`bun run remote -- <command>` on a boat machine), with root or passwordless sudo for a starved cell, and Docker for hosted files";

const admissionReproduce = (kind: AdmissionKind, file: string, journey?: string) =>
  `${admissionUnitCommand({ kind, file, cell: "<cell>", runs: 25, ...(journey === undefined ? {} : { journey }) })}, ${reproduceWhere}`;

const seedOfFailure = (failure: string | undefined) => {
  const match = /seed (\d+)/u.exec(failure ?? "");
  return match === null ? undefined : Number(match[1]);
};

const admission = Command.make(
  "admission",
  {
    out: Flag.String("out").pipe(Flag.withDefault(".gate/admission")),
    baseRef: Flag.String("base-ref").pipe(Flag.withDefault("origin/main")),
    kind: Flag.Literals("kind", AdmissionKind.literals),
    file: Flag.String("file"),
    key: Flag.String("key").pipe(Flag.withDefault("local")),
    cacheKey: Flag.String("cache-key").pipe(Flag.withDefault("local")),
    cell: Flag.Int("cell"),
    part: Flag.Int("part").pipe(Flag.withDefault(0)),
    runs: Flag.Int("runs"),
    seed: Flag.Int("seed").pipe(Flag.optional),
    deadlineSeconds: Flag.Int("deadline-seconds").pipe(Flag.optional),
    budget: Flag.String("budget").pipe(Flag.withDefault("")),
    awaited: Flag.Boolean("awaited").pipe(Flag.withDefault(false)),
    members: Flag.String("members").pipe(Flag.withDefault("")),
    sizedToThisMachine: Flag.Boolean("sized-to-this-machine").pipe(Flag.withDefault(false)),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = path.resolve(".");
      const out = path.resolve(flags.out);
      yield* fs.remove(out, { recursive: true, force: true });
      yield* fs.makeDirectory(out, { recursive: true });
      const cpus = availableParallelism();
      const matrix = flags.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(cpus);
      const matrixCell = flags.cell % matrix.length;
      const cell = cellOfSlot(matrix, flags.cell);
      if (cell === undefined)
        return yield* Effect.fail(
          new Error(`There is no ${flags.kind} admission cell ${flags.cell}.`),
        );
      const members = flags.members
        .split(",")
        .filter((member) => member !== "")
        .map((member) => {
          const [journey, key] = member.split("=");
          return { journey: journey!, key: key ?? "" };
        });
      const unitShape = {
        kind: flags.kind,
        file: flags.file,
        ...(members.length > 0 ? { journeys: members } : {}),
      };
      const machineMb = Math.floor(totalmem() / 1024 / 1024);
      const hand = handRunOf({
        sizedToThisMachine: flags.sizedToThisMachine,
        inGithubActions: process.env.GITHUB_ACTIONS === "true",
        machineMb,
        cpus,
        unit: unitShape,
        cell,
        cellIndex: flags.cell,
        evidence: { out, insideCheckout: insideGitWorkTree(out) },
      });
      if (hand.refused !== undefined) {
        yield* Console.log(`::error title=Admission unit refused::${hand.refused}`);
        process.exitCode = 1;
        return;
      }
      const parallel = hand.parallel;
      const unitMemory = hand.memory;
      if (hand.line !== undefined) yield* Console.log(hand.line);
      if (unitMemory !== undefined && machineMb < unitMemory.machineMb * 0.95) {
        yield* Console.log(
          `::error title=Admission planned wrongly::${flags.file} cell ${flags.cell} part ${flags.part} was planned for a ${Math.round(unitMemory.machineMb / 1024)} GB machine (${parallel} runs at once, ${Math.round(unitMemory.shareMb / 1024)} GB each), and this machine has ${Math.round(machineMb / 1024)} GB. Nothing ran and nothing is recorded; no journey failed.`,
        );
        process.exitCode = 1;
        return;
      }
      const unitKey = createHash("sha256")
        .update(
          JSON.stringify([
            flags.cacheKey,
            flags.kind,
            flags.file,
            flags.members,
            flags.cell,
            flags.part,
          ]),
        )
        .digest("hex")
        .slice(0, 16);
      const unitFiles = flags.file.split(admissionFileSeparator).filter((file) => file !== "");
      const budgetMs = Option.getOrElse(
        Option.map(flags.deadlineSeconds, (value) => value * 1000),
        () =>
          unitBudgetOf({
            ...unitShape,
            ...(flags.budget === "" ? {} : { budgetMs: Number(flags.budget) * 1000 }),
          }),
      );
      const clock = flags.awaited ? handedClockOf(process.env) : undefined;
      if (flags.awaited && clock === undefined)
        yield* Console.log(
          `gate: the plan handed this awaited unit no clock for attempt ${attemptOf(process.env)} (${attemptClockVariable} is unset, or names the attempt that planned it when only failed jobs were re-run), so it ends by its own budget alone`,
        );
      else if (clock !== undefined)
        yield* Console.log(`gate: this unit's clock starts at ${clockWords(clock)}`);
      const clockEndsAt = clockEndsAtMs(clock, awaitedUnitsEndByMs);
      let deadlineMs = budgetMs;
      if (flags.kind === "journeys" && members.length === 0) {
        const items = declaredJourneys
          .filter((journey) => unitFiles.includes(journeyFileOf(journey.id)))
          .map((journey) => ({
            journey: journey.id,
            file: journeyFileOf(journey.id),
            key: "",
            runs: flags.runs,
            alone: false,
          }));
        const split = journeyBatchUnits({
          items,
          cell: matrixCell,
          costs: new Map(),
          timings: new Map(),
          unitKeyOf: (batch) => batch.map((member) => member.journey).join(","),
        }).filter((unit) => unit.part === 0);
        yield* Console.log(
          `gate: no --members given, so this runs the whole of ${flags.file}, all ${items.length} journeys in every run. The gate never runs that: it admits journey by journey, and with no recorded times it would split this cell into ${split.length} batch${split.length === 1 ? "" : "es"}:\n${split.map((unit) => `  --members ${unit.journeys!.map((member) => member.journey).join(",")}`).join("\n")}`,
        );
      }
      yield* Console.log(
        `gate: admitting ${flags.file}${members.length > 0 ? `, ${members.length} of its journeys (${members.map((member) => member.journey).join(", ")})` : ""}: matrix cell ${matrixCell} (${describeCell(cell)}) part ${flags.part}, ${flags.runs} runs, ${parallel} at a time`,
      );
      const log = path.join(out, "admission.log");
      const begin = yield* Clock.currentTimeMillis;
      let failedRuns = 0;
      let doneRuns = 0;
      let buildFailed = false;
      let failure = "";
      let offNetwork: string | undefined;
      let journeyRuns: ReadonlyArray<AdmissionRun> = [];
      let starts: NonNullable<AdmissionUnitResult["starts"]> = [];
      let memoryRecord:
        | {
            readonly lowestAvailableMb?: number;
            readonly refused: ReadonlyArray<{ readonly run: number; readonly message: string }>;
          }
        | undefined;
      if (flags.kind !== "journeys") {
        const runner =
          flags.kind === "hosted" ? "ci/scripts/hosted-admission.ts" : "scripts/test-admission.ts";
        const watched = watchedInsideNamespace({
          suite: `admission of ${flags.file}`,
          results: out,
          containers: flags.kind === "hosted",
          command: "sh",
          args: [
            "-c",
            `bun run apps:build && node ${runner} --cell ${matrixCell} --runs ${flags.runs} --parallel ${parallel} --deadline-seconds ${Math.round(deadlineMs / 1000)}${clockEndsAt === undefined ? "" : ` --ends-at ${clockEndsAt}`} --unit-key ${unitKey}${Option.isSome(flags.seed) ? ` --seed ${flags.seed.value}` : ""} "$@"`,
            "admission",
            ...unitFiles,
          ],
        });
        const code = yield* runLogged(root, watched.command, watched.args, log);
        offNetwork = networkProblem(yield* readNetwork(out), `admission of ${flags.file}`);
        const runsDirectory = path.join(root, ".lab", "admission");
        if (yield* fs.exists(runsDirectory)) {
          yield* fs.makeDirectory(path.join(out, "runs"), { recursive: true });
          for (const batch of yield* fs.readDirectory(runsDirectory))
            for (const entry of yield* fs.readDirectory(path.join(runsDirectory, batch)))
              if (entry.endsWith(".log"))
                yield* fs.copyFile(
                  path.join(runsDirectory, batch, entry),
                  path.join(out, "runs", `${batch}-${entry}`),
                );
        }
        const text = (yield* fs.exists(log)) ? yield* fs.readFileString(log) : "";
        const counted = /admission: (\d+)\/(\d+) clean runs/u.exec(text);
        doneRuns = counted === null ? (code === 0 ? flags.runs : 0) : Number(counted[2]);
        failedRuns =
          counted === null ? (code === 0 ? 0 : flags.runs) : doneRuns - Number(counted[1]);
        if (counted === null && code !== 0) doneRuns = flags.runs;
        failure = text
          .split("\n")
          .filter((line) => line.includes(" FAIL ") || line.trimStart().startsWith("replay:"))
          .slice(0, 20)
          .join("\n");
        if (failedRuns > 0 && failure === "") failure = tailOf(text);
      } else {
        const build = yield* runLogged(root, "bun", ["run", "journeys:build"], log);
        if (build !== 0) {
          buildFailed = true;
          failedRuns = flags.runs;
          doneRuns = flags.runs;
          failure = `bun run journeys:build exited ${build}; see admission.log`;
        } else {
          deadlineMs =
            unitDeadlineMs({
              budgetMs,
              endsAtMs: clockEndsAt,
              nowMs: yield* Clock.currentTimeMillis,
            }).deadlineMs ?? budgetMs;
          const cellRuns = yield* runJourneyAdmissionCell({
            root,
            files: unitFiles,
            cell,
            runs: flags.runs,
            parallel,
            out: path.join(out, "runs"),
            deadlineMs,
            ...(unitMemory === undefined ? {} : { memoryShareMb: unitMemory.shareMb }),
            unitKey,
            ...(Option.isSome(flags.seed) ? { seed: flags.seed.value } : {}),
            ...(members.length > 0 ? { journeys: members.map((member) => member.journey) } : {}),
          });
          const runs = cellRuns.runs;
          journeyRuns = runs;
          starts = cellRuns.starts;
          memoryRecord = cellRuns.memory;
          offNetwork = cellRuns.offNetwork;
          doneRuns = runs.length;
          const failed = runs.filter((candidate) => candidate.failures.length > 0);
          failedRuns = failed.length;
          failure = failed
            .slice(0, 5)
            .map(
              (candidate) =>
                `run ${candidate.run} seed ${candidate.seed ?? "?"}: ${withoutColours(candidate.failures.join(" | "))}`,
            )
            .join("\n");
        }
      }
      if (offNetwork !== undefined && doneRuns > 0) {
        failedRuns = doneRuns;
        failure = failure === "" ? offNetwork : `${offNetwork}\n${failure}`;
      }
      const durationMs = (yield* Clock.currentTimeMillis) - begin;
      const context = yield* forgeContext(root, flags.baseRef);
      const unitLog = [
        ...((yield* fs.exists(log)) ? [yield* fs.readFileString(log)] : []),
        ...((yield* fs.exists(path.join(out, "runs", "admission-runs.log")))
          ? [yield* fs.readFileString(path.join(out, "runs", "admission-runs.log"))]
          : []),
      ].join("\n");
      const cutAfterMs = [
        ...unitLog.matchAll(
          /(?:still running|was cut) at the [\d.]+ s deadline, ([\d.]+) s after it started/gu,
        ),
      ].map((match) => Math.round(Number(match[1]) * 1000));
      if (memoryRecord !== undefined && memoryRecord.refused.length > 0) {
        yield* Console.log(
          `::error title=Admission planned wrongly::${flags.file} cell ${flags.cell} part ${flags.part}: the memory check refused ${memoryRefusalsOf(memoryRecord.refused.length)} before ${memoryRecord.refused.length === 1 ? "it" : "they"} started. The plan gave each run ${Math.round((unitMemory?.shareMb ?? 0) / 1024)} GB with ${parallel} at once on a ${Math.round((unitMemory?.machineMb ?? 0) / 1024)} GB machine; this machine has ${Math.round(machineMb / 1024)} GB, and ${memoryRecord.lowestAvailableMb ?? "?"} MB was its lowest available. Nothing is recorded and no journey failed: ${memoryRecord.refused[0]!.message}`,
        );
        process.exitCode = 1;
        return;
      }
      const clockCut = /the verdict's clock ends this unit/u.test(unitLog) || deadlineMs < budgetMs;
      if (doneRuns === 0 && clockCut) {
        yield* Console.log(
          `gate: the verdict's clock ended admission of ${flags.file} before a run finished; nothing is recorded, and the unit runs again on a later push`,
        );
        return;
      }
      const batched = flags.kind === "journeys" ? members.length > 1 : unitFiles.length > 1;
      if (doneRuns === 0 && batched && cutAfterMs.length > 0) {
        const ranMs = Math.min(...cutAfterMs);
        const costs = tooBigCosts({
          kind: flags.kind,
          cell: flags.cell,
          files: unitFiles,
          ...(flags.kind === "journeys"
            ? { journeys: members.map((member) => member.journey) }
            : {}),
          ranMs,
        });
        const shareMs = costs[0]![1];
        yield* fs.writeFileString(path.join(out, admissionTooBigFile), JSON.stringify({ costs }));
        const subjects =
          flags.kind === "journeys" ? `${members.length} journeys` : `${unitFiles.length} files`;
        const subject = flags.kind === "journeys" ? "journey" : "file";
        yield* Console.log(
          `gate: the plan gave this unit more than one run of its ${subjects} can do in ${deadlineMs / 1000} s (a run was still going ${(ranMs / 1000).toFixed(1)} s after it started). That says nothing about the tests: nothing is recorded as passed, failed or unfinishable, each ${subject}'s run is now known to take at least ${(shareMs / 1000).toFixed(0)} s in this cell, and the next plan splits them.`,
        );
        return;
      }
      if (doneRuns === 0 && cutAfterMs.length === 0) {
        yield* Console.log(
          `gate: admission of ${flags.file} started no run; nothing is recorded, and the unit runs again on a later push`,
        );
        return;
      }
      const memberResults = members.map((member) => {
        const ran = journeyRuns.flatMap((run) => {
          const own = run.journeys.find((result) => result.journey === member.journey);
          if (own !== undefined) return [{ failed: !own.passed, ms: own.ms }];
          const outside = run.failures.length > 0 && run.journeys.every((result) => result.passed);
          return outside ? [{ failed: true, ms: 0 }] : [];
        });
        const wholeUnitFailed = offNetwork !== undefined || buildFailed;
        return {
          journey: member.journey,
          key: member.key,
          runs: wholeUnitFailed ? doneRuns : ran.length,
          failedRuns: wholeUnitFailed ? doneRuns : ran.filter((result) => result.failed).length,
          longestMs: Math.max(0, ...ran.map((result) => result.ms)),
        };
      });
      const record: AdmissionUnitResult = {
        kind: flags.kind,
        file: flags.file,
        key: flags.key,
        cacheKey: flags.cacheKey,
        plannedRuns: flags.runs,
        cell: flags.cell,
        part: flags.part,
        outcome: doneRuns === 0 ? "unfinishable" : failedRuns === 0 ? "passed" : "failed",
        runs: doneRuns,
        ...(doneRuns === 0 ? { runningMs: Math.min(...cutAfterMs) } : {}),
        failedRuns,
        durationMs,
        commit: context.tested,
        ...(context.run === undefined ? {} : { runUrl: context.run.url }),
        recordedAt: DateTime.formatIso(yield* DateTime.now),
        ...(failedRuns === 0 && doneRuns > 0
          ? {}
          : doneRuns === 0
            ? {
                failure: `no run finished inside the unit's ${deadlineMs / 1000} s budget: ${cutAfterMs.length} run${cutAfterMs.length === 1 ? " was" : "s were"} still going, the shortest ${(Math.min(...cutAfterMs) / 1000).toFixed(1)} s after it started`,
              }
            : { failure }),
        ...(members.length > 0 ? { journeys: memberResults } : {}),
        ...(starts.length > 0 ? { starts } : {}),
        ...(unitMemory === undefined
          ? {}
          : {
              memory: {
                machineMb,
                shareMb: unitMemory.shareMb,
                runsAtOnce: parallel,
                ...(memoryRecord?.lowestAvailableMb === undefined
                  ? {}
                  : { lowestAvailableMb: memoryRecord.lowestAvailableMb }),
              },
            }),
      };
      yield* fs.writeFileString(
        path.join(out, "admission-unit.json"),
        Schema.encodeSync(AdmissionUnitResultJson)(record),
      );
      yield* githubOutputs({ outcome: record.outcome, count: finishedUnitCount(record) });
      yield* Console.log(
        `gate: admission of ${flags.file} cell ${flags.cell} part ${flags.part}: ${doneRuns - failedRuns}/${doneRuns} clean runs${doneRuns < flags.runs ? ` of ${flags.runs} planned, stopped at the deadline` : ""} in ${(durationMs / 1000).toFixed(0)} s${failure === "" ? "" : `\n${failure}`}`,
      );
      if (failedRuns > 0 || doneRuns === 0) process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Run one admission unit: one file, one cell of the perturbation matrix, a share of its runs. On a runner, never the shared host.",
  ),
);

const admissionTooBigFile = "admission-too-big.json";
const TooBigJson = Schema.fromJsonString(
  Schema.Struct({ costs: Schema.Array(Schema.Tuple([Schema.String, Schema.Number])) }),
);

const readReports = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const reports: Array<{ readonly report: GateReport; readonly directory: string }> = [];
    const units: Array<AdmissionUnitResult> = [];
    const tooBig: Array<readonly [string, number]> = [];
    for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
      const file = path.join(directory, entry);
      const name = path.basename(entry);
      if (name === "report.json" && !entry.includes(`evidence${path.sep}`))
        reports.push({
          report: yield* Schema.decodeUnknownEffect(GateReportJson)(yield* fs.readFileString(file)),
          directory: path.dirname(file),
        });
      if (name === "admission-unit.json")
        units.push(
          yield* Schema.decodeUnknownEffect(AdmissionUnitResultJson)(
            yield* fs.readFileString(file),
          ),
        );
      if (name === admissionTooBigFile)
        tooBig.push(
          ...(yield* Schema.decodeUnknownEffect(TooBigJson)(yield* fs.readFileString(file))).costs,
        );
    }
    return { reports, units, tooBig };
  });

const missingStep = (id: string, title: string, blocking: boolean): StepResult => ({
  id: Schema.decodeSync(StepId)(id),
  title,
  group: "journeys",
  outcome: "not-run",
  startedAtMs: 0,
  durationMs: 0,
  inputs: { key: "", fineKey: "", fineWouldReuse: false },
  reproduce: "",
  next: `This machine sent no report, so its journeys did not run. See the run's jobs.`,
  ...(blocking ? {} : { blocking: false }),
});

export const admissionResults = (
  plan: GatePlan,
  units: ReadonlyArray<AdmissionUnitResult>,
): ReadonlyArray<AdmissionResult> =>
  plan.admission.map((entry) => {
    const byJourney = entry.journey !== undefined;
    const harnessJourneys = entry.kind === "journeys" && entry.file.startsWith(harnessCheckPrefix);
    const owns = (member: { readonly journey: string; readonly key: string }) =>
      harnessJourneys
        ? member.key === harnessMemberKey(entry.key, member.journey)
        : member.key === entry.key;
    const memberOf = (unit: {
      readonly journeys?: ReadonlyArray<{ readonly journey: string; readonly key: string }>;
    }) => unit.journeys?.find(owns);
    const failedRunsOf = (unit: AdmissionUnitResult) =>
      byJourney || harnessJourneys
        ? (unit.journeys ?? []).filter(owns).reduce((sum, member) => sum + member.failedRuns, 0)
        : unit.failedRuns;
    const here = units.filter(
      (unit) =>
        unit.kind === entry.kind &&
        (byJourney || harnessJourneys ? memberOf(unit) !== undefined : unit.key === entry.key),
    );
    const wholeUnitFailed = (unit: AdmissionUnitResult) =>
      unit.outcome === "failed" &&
      (unit.journeys ?? []).every((member) => member.failedRuns === 0 && member.runs === 0);
    const failedHere = here.filter((unit) =>
      byJourney ? failedRunsOf(unit) > 0 || wholeUnitFailed(unit) : unit.outcome === "failed",
    );
    const harnessCheck = entry.file.startsWith(harnessCheckPrefix);
    const aloneMemberOf = (unit: AdmissionUnitResult) => {
      if (harnessJourneys)
        return unit.journeys?.length === 1 && owns(unit.journeys[0]!)
          ? unit.journeys[0]!.journey
          : undefined;
      return unit.file.includes(admissionFileSeparator) ? undefined : unit.file;
    };
    const unfinishableHere: ReadonlyArray<{
      readonly cell: number;
      readonly runningMs: number;
      readonly member?: string;
    }> = [
      ...entry.unfinishable,
      ...here.flatMap((unit) => {
        if (unit.outcome !== "unfinishable") return [];
        if (harnessCheck) {
          const member = aloneMemberOf(unit);
          return member === undefined
            ? []
            : [{ cell: unit.cell, runningMs: unit.runningMs ?? 0, member }];
        }
        return !byJourney || unit.journeys?.length === 1
          ? [{ cell: unit.cell, runningMs: unit.runningMs ?? 0 }]
          : [];
      }),
    ];
    const excused = new Set(
      unfinishableHere.flatMap((unit) => (unit.member === undefined ? [] : [unit.member])),
    );
    const slowFiles = harnessCheck
      ? [...excused]
      : [
          ...new Set(
            here.filter((unit) => unit.outcome === "unfinishable").map((unit) => unit.file),
          ),
        ];
    const later = plan.admissionUnits.later.filter(
      (unit) => unit.key === entry.key || memberOf(unit) !== undefined,
    ).length;
    const returned = new Set(units.map((unit) => unit.cacheKey));
    const silent = plan.admissionUnits.now.filter(
      (unit) =>
        (unit.key === entry.key || memberOf(unit) !== undefined) && !returned.has(unit.cacheKey),
    ).length;
    const finishedHere = here.filter(
      (unit) => unit.runs >= unit.plannedRuns && failedRunsOf(unit) === 0,
    );
    const passingRuns = (cell: number, member: string | undefined) =>
      here
        .filter((unit) => unit.cell === cell)
        .reduce((sum, unit) => {
          if (harnessJourneys)
            return unit.outcome === "unfinishable"
              ? sum
              : (unit.journeys ?? [])
                  .filter((run) => owns(run) && run.journey === member && run.failedRuns === 0)
                  .reduce((runs, run) => runs + run.runs, sum);
          if (unit.outcome !== "passed" || unit.failedRuns !== 0) return sum;
          if (member !== undefined && !unit.file.split(admissionFileSeparator).includes(member))
            return sum;
          return sum + unit.runs;
        }, 0);
    const earnedHere = entry.file.startsWith(harnessCheckPrefix)
      ? (entry.owed ?? []).reduce(
          (sum, owed) => sum + Math.min(owed.passes, passingRuns(owed.cell, owed.member)),
          0,
        )
      : here.reduce(
          (sum, unit) =>
            sum +
            (byJourney
              ? (unit.journeys ?? [])
                  .filter(owns)
                  .reduce((runs, member) => runs + (member.failedRuns === 0 ? member.runs : 0), 0)
              : unit.outcome === "passed" ||
                  (unit.outcome === "unfinishable" && unit.failedRuns === 0)
                ? unit.runs
                : 0),
          0,
        );
    const passes =
      entry.passes === undefined
        ? undefined
        : {
            earned: Math.min(entry.passes.required, entry.passes.earned + earnedHere),
            required: entry.passes.required,
          };
    const done = Math.min(
      entry.units,
      entry.done +
        (entry.owed?.filter((owed) => passingRuns(owed.cell, owed.member) >= owed.passes).length ??
          0) +
        new Set(
          (entry.owed === undefined ? finishedHere : []).map((unit) => `${unit.cell}-${unit.part}`),
        ).size,
    );
    const owedLeft = (entry.owed ?? []).filter(
      (owed) =>
        (owed.member === undefined || !excused.has(owed.member)) &&
        passingRuns(owed.cell, owed.member) < owed.passes,
    );
    const state: AdmissionResult["state"] =
      entry.state === "failed" || failedHere.length > 0
        ? "failed"
        : harnessCheck
          ? (entry.owed === undefined ? done < entry.units : owedLeft.length > 0)
            ? "pending"
            : excused.size > 0
              ? "awaits-owner"
              : entry.state === "reused"
                ? "reused"
                : "admitted"
          : unfinishableHere.length > 0
            ? "unfinishable"
            : entry.state === "reused"
              ? "reused"
              : done >= entry.units
                ? "admitted"
                : "pending";
    const finding =
      excused.size === 0
        ? undefined
        : `${slowFiles.join(", ")} cannot finish one run alone in ${[...new Set(unfinishableHere.filter((unit) => unit.member !== undefined).map((unit) => `cell ${unit.cell}`))].join(", ")}: still going after ${(Math.min(...unfinishableHere.filter((unit) => unit.member !== undefined).map((unit) => unit.runningMs)) / 1000).toFixed(0)} s, the largest budget a unit gets. This is a finding about ${excused.size === 1 ? "that test" : "those tests"}, too slow under starvation, not about this change: the change touched the ${entry.kind} harness, not ${excused.size === 1 ? "this test" : "these tests"}, so ${excused.size === 1 ? "it does" : "they do"} not fail the pull request and ${excused.size === 1 ? "waits" : "wait"} for ${excused.size === 1 ? "the test's owner" : "their owners"}. Reproduce: ${admissionUnitCommand({ kind: entry.kind, file: harnessJourneys ? journeyFileOf(slowFiles[0]!) : slowFiles[0]!, cell: unfinishableHere.find((unit) => unit.member === slowFiles[0])!.cell, runs: 1, ...(harnessJourneys ? { journey: slowFiles[0]! } : {}) })} (${reproduceWhere})`;
    const everyRunFailed =
      failedHere.length > 0 &&
      failedHere.every((unit) => failedRunsOf(unit) === unit.runs) &&
      failedHere.some((unit) => {
        const matrix =
          unit.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus);
        return cellOfSlot(matrix, unit.cell)?.load === "idle";
      });
    const firstFailed = failedHere[0];
    const failedSeed = seedOfFailure(firstFailed?.failure);
    const failedBatch = firstFailed?.journeys?.map((member) => member.journey).join(",");
    const failedReproduce =
      firstFailed === undefined
        ? undefined
        : `${admissionUnitCommand({ kind: firstFailed.kind, file: firstFailed.file, cell: firstFailed.cell, runs: 1, ...(failedSeed === undefined ? {} : { seed: failedSeed }), ...(failedBatch === undefined ? {} : { journey: failedBatch }) })}, the failing run of cell ${firstFailed.cell} (${cellWords(cellOfSlot(firstFailed.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus), firstFailed.cell)!)}) with its seed, ${reproduceWhere}`;
    const detail =
      failedHere.length > 0
        ? `${everyRunFailed ? `every run failed, the idle ones included: this is not a flaky test but a file that does not run under ${entry.kind === "hosted" ? "the hosted admission runner" : "admission"} at all. Run it the way its suite runs it (${entry.kind === "hosted" ? "bun run test:hosted" : entry.kind === "journeys" ? "bun run journeys" : "bun run test"} ${entry.file}) and fix what stops it there first.\n` : ""}${failedHere
            .map((unit) => {
              const seed = seedOfFailure(unit.failure);
              const batch = unit.journeys?.map((member) => member.journey).join(",");
              const matrix =
                unit.kind === "journeys"
                  ? journeyAdmissionMatrix
                  : admissionMatrix(admissionMachineCpus);
              return `cell ${unit.cell} (${cellWords(cellOfSlot(matrix, unit.cell)!)}) part ${unit.part}${batch === undefined ? "" : `, a batch of ${unit.journeys!.length} (${batch})`}: ${unit.failure ?? "failed"}\n  reproduce this run, the same batch and seed: ${admissionUnitCommand({ kind: unit.kind, file: unit.file, cell: unit.cell, runs: 1, ...(seed === undefined ? {} : { seed }), ...(batch === undefined ? {} : { journey: batch }) })} (${reproduceWhere})`;
            })
            .join("\n")}`
        : entry.failed.length > 0
          ? `already failed for these inputs (${entry.failed
              .map((failed) =>
                failed.replace(/cell (\d+)/u, (named, cell: string) => {
                  const known = cellOfSlot(
                    entry.kind === "journeys"
                      ? journeyAdmissionMatrix
                      : admissionMatrix(admissionMachineCpus),
                    Number(cell),
                  );
                  return known === undefined ? named : `${named} (${cellWords(known)})`;
                }),
              )
              .join(", ")}); the same inputs give the same result, so it is not run again`
          : state === "awaits-owner"
            ? finding
            : state === "unfinishable"
              ? `cannot be admitted here: in ${[...new Set(unfinishableHere.map((unit) => unit.cell))].map((cell) => `cell ${cell} (${describeCell(cellOfSlot(entry.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(admissionMachineCpus), cell)!)})`).join(", ")}, no run finished inside the unit's ${(entry.kind === "journeys" ? journeyBudgetOf({ file: entry.file, ...(entry.journey === undefined ? {} : { journeys: [{ journey: entry.journey, key: entry.key }] }) }, unfinishableHere[0]!.cell) : unitBudgetOf({ kind: entry.kind, file: entry.file })) / 1000} s budget (runs were still going ${(Math.min(...unfinishableHere.map((unit) => unit.runningMs)) / 1000).toFixed(1)} s after they started). This is not a flaky test and it is not waiting: ${entry.journey === undefined ? "the file" : `the journey ${entry.journey}, run alone,`} needs a run that fits the budget under that condition. Reproduce: ${admissionUnitCommand({ kind: entry.kind, file: entry.file, cell: unfinishableHere[0]!.cell, runs: 1, ...(entry.journey === undefined ? {} : { journey: entry.journey }) })} (${reproduceWhere})`
              : state === "pending"
                ? plan.admissionBudget.units === 0 && !harnessCheck
                  ? `${plan.admissionBudget.variable} is 0, so no new or changed test file or journey is admitted on this push: ${plan.admission.filter((candidate) => candidate.state === "pending" && !candidate.file.startsWith(harnessCheckPrefix)).length} are waiting, and nothing admitted earlier is lost; harness checks are not held to that budget and still fill the backlog`
                  : `${finding === undefined ? "" : `${finding}; the check still waits for every other ${harnessJourneys ? "journey" : "file"} to have its owed passes: `}${passes === undefined ? "" : `${passes.earned} of ${passes.required} passes earned; `}${silent > 0 ? `${silent} unit${silent === 1 ? "" : "s"} this verdict waited for returned no result: the job ended before it recorded one (see the run's admission jobs), so nothing about ${silent === 1 ? "it" : "them"} is judged, neither a pass nor a failure, and ${silent === 1 ? "it runs" : "they run"} again on the next push or "re-run all jobs"; ` : ""}${entry.units - done} of ${entry.units} units still to finish${later > 0 ? `; ${later} run in this run's backlog and keep their results, so the next push or "re-run all jobs" sees them` : '; they run on the next push or on "re-run all jobs"'}${plan.admissionUnits.deferred > 0 ? `; this push scheduled ${plan.admissionUnits.now.length + plan.admissionUnits.later.length} units, the budget ${plan.admissionBudget.set ? `${plan.admissionBudget.variable} sets` : "the gate gives when that variable is unset"} (${plan.admissionBudget.units}), and ${plan.admissionUnits.deferred} more wait for later pushes` : ""}`
                : undefined;
    return {
      kind: entry.kind,
      file: entry.file,
      ...(entry.journey === undefined ? {} : { journey: entry.journey }),
      key: entry.key,
      state,
      units: entry.units,
      done,
      ranHere: here.length,
      ...(passes === undefined ? {} : { passes }),
      runningLater: later,
      failedRuns: here.reduce((sum, unit) => sum + failedRunsOf(unit), 0),
      ...(here.length === 0
        ? {}
        : { slowestUnitMs: Math.max(...here.map((unit) => unit.durationMs)) }),
      reproduce: failedReproduce ?? admissionReproduce(entry.kind, entry.file, entry.journey),
      ...(detail === undefined ? {} : { detail }),
    };
  });

export const countsOf = (admissions: ReadonlyArray<AdmissionResult>) => {
  const open = admissions.filter((admission) => admission.state === "pending");
  return open.length === 0
    ? {
        waitedForAdmission: true,
        because:
          admissions.length === 0
            ? "the change needed no admission"
            : `every admission the change needed was decided in this verdict (${admissions.length})`,
      }
    : {
        waitedForAdmission: false,
        because: `${open.length} admission${open.length === 1 ? " was" : "s were"} still pending: ${open
          .slice(0, 5)
          .map((admission) =>
            admission.journey === undefined ? admission.file : `journey ${admission.journey}`,
          )
          .join(", ")}`,
      };
};

export const mergeReports = (
  reports: ReadonlyArray<GateReport>,
  plan: GatePlan | undefined,
  units: ReadonlyArray<AdmissionUnitResult>,
) => {
  const first = reports.find((report) => report.group === "checks") ?? reports[0]!;
  const order = new Map(gateSteps.map((step, index) => [step.id as string, index]));
  const byId = new Map<string, StepResult>();
  for (const report of reports)
    for (const step of report.steps) {
      const existing = byId.get(step.id);
      if (existing === undefined || (stepPassed(existing) && !stepPassed(step)))
        byId.set(step.id, step);
    }
  const missing = ["checks", "tests", ...(plan?.hosted.planned === true ? ["hosted"] : [])].filter(
    (group) => !reports.some((report) => report.group === group),
  );
  const silentMachines: Array<{
    readonly id: string;
    readonly side: JourneySide;
    readonly shard: number;
  }> = [];
  for (const { side, shard } of plan === undefined ? [] : journeyStepsOf(plan.journeys)) {
    const id = journeyStepId(side, shard);
    if (!byId.has(id)) silentMachines.push({ id, side, shard });
    if (!byId.has(id))
      byId.set(
        id,
        missingStep(id, `journeys on ${sideTitle(side)}, machine ${shard}`, side === "after"),
      );
  }
  const steps = [...byId.values()].sort(
    (left, right) =>
      (order.get(left.id) ?? 99) - (order.get(right.id) ?? 99) || left.id.localeCompare(right.id),
  );
  const tests = reports.find((report) => report.tests !== undefined)?.tests;
  const journeys = reports.flatMap((report) => report.journeys ?? []);
  const admissions = plan === undefined ? [] : admissionResults(plan, units);
  const partial = {
    steps,
    ...(tests === undefined ? {} : { tests }),
    ...(admissions.length === 0 ? {} : { admissions }),
  };
  const { group: _group, ...shared } = first;
  const report: GateReport = {
    ...shared,
    totalMs: Math.max(...reports.map((candidate) => candidate.totalMs)),
    ...partial,
    ...(journeys.length === 0 ? {} : { journeys }),
    verdict: missing.length > 0 ? "fail" : verdictOf(partial),
    counts: countsOf(admissions),
  };
  const silent = new Set(silentMachines.map((machine) => machine.id));
  const failedElsewhere =
    steps.some((step) => !silent.has(step.id) && blocks(step) && !stepPassed(step)) ||
    (tests !== undefined && (tests.failed > 0 || tests.breaches.length > 0));
  const missingMachines: ReadonlyArray<MissingMachine> = [
    ...missing.map((group) => ({ label: `the ${group} job's steps`, jobPrefix: group })),
    ...silentMachines.map((machine) => ({
      label: `the journeys of machine ${machine.shard} on ${sideTitle(machine.side)}`,
      jobPrefix: `journeys ${machine.side} ${machine.shard}`,
    })),
  ];
  return { report, missing, missingMachines, failedElsewhere };
};

const checksOf = (report: GateReport, url: string): ReadonlyArray<Check> =>
  report.steps.map((step) => ({
    name: step.title,
    status: stepPassed(step)
      ? "passed"
      : step.outcome === "not-run" || !blocks(step)
        ? "skipped"
        : "failed",
    durationMs: step.durationMs,
    url,
  }));

const unexpectedStep = (moved: ReadonlyArray<string>): StepResult => ({
  id: Schema.decodeSync(StepId)("journeys-plan"),
  title: "journeys match the plan",
  group: "journeys",
  outcome: "failed",
  startedAtMs: 0,
  durationMs: 0,
  inputs: { key: "", fineKey: "", fineWouldReuse: false },
  reproduce: "bun run journeys --update <file>",
  tail: moved.map((id) => `moved without being planned: ${id}`).join("\n"),
  next: `These checkpoints look different before and after, but the change did not record a new tree for them: ${moved.join(", ")}. If the change is meant to move them, run bun run journeys --update for their files and commit the recorded trees, so the plan expects the change. If it is not, the same journey gives two answers for one product: a flake to fix.`,
});

const recordKnown = (
  known: string,
  report: GateReport | undefined,
  units: ReadonlyArray<AdmissionUnitResult>,
  tooBig: ReadonlyArray<readonly [string, number]> = [],
  harnessKey?: string,
  commit?: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const costsFile = path.join(known, "admission-costs.json");
    yield* fs.makeDirectory(known, { recursive: true });
    const costs = new Map<string, number>(
      (yield* fs.exists(costsFile))
        ? (JSON.parse(yield* fs.readFileString(costsFile)) as ReadonlyArray<[string, number]>)
        : [],
    );
    const cpus = admissionMachineCpus;
    for (const unit of units) {
      for (const member of unit.journeys ?? [])
        if (member.longestMs > 0)
          costs.set(journeyCostKey(member.journey, unit.cell), member.longestMs);
      if (unit.journeys !== undefined || unit.runs === 0) continue;
      const matrix = unit.kind === "journeys" ? journeyAdmissionMatrix : admissionMatrix(cpus);
      const cell = cellOfSlot(matrix, unit.cell);
      if (cell === undefined) continue;
      const parallel =
        unit.kind === "journeys" ? journeyCellParallelism(cell, cpus) : cellParallelism(cell, cpus);
      costs.set(
        runCostKey(unit.kind, unit.file, unit.cell),
        Math.round(unit.durationMs / Math.ceil(unit.runs / parallel)),
      );
    }
    for (const [key, ms] of tooBig) costs.set(key, Math.max(costs.get(key) ?? 0, ms));
    const startsFile = path.join(known, productStartsFile);
    const earlierStarts = new Map<string, ReadonlyArray<number>>(
      (yield* fs.exists(startsFile))
        ? (JSON.parse(yield* fs.readFileString(startsFile)) as ReadonlyArray<
            [string, ReadonlyArray<number>]
          >)
        : [],
    );
    const measuredStarts = units.flatMap((unit) =>
      (unit.starts ?? []).map(
        (start) => [productStartKey(productsOfUnit(unit), unit.cell), start.totalMs] as const,
      ),
    );
    if (measuredStarts.length > 0)
      yield* fs.writeFileString(
        startsFile,
        JSON.stringify([...recordProductStarts(earlierStarts, measuredStarts)]),
      );
    yield* fs.writeFileString(costsFile, JSON.stringify([...costs]));
    if (report?.tests !== undefined && report.tests.files.length > 0)
      yield* fs.writeFileString(
        path.join(known, testTimesFile),
        JSON.stringify(report.tests.files.map((file) => [file.file, file.durationMs])),
      );
    const finishedFile = path.join(known, finishedUnitsFile);
    const scopedCommit = commit !== undefined && commit !== "" ? commit : undefined;
    const earlierFinished: ReadonlyArray<string> = (yield* fs.exists(finishedFile))
      ? (JSON.parse(yield* fs.readFileString(finishedFile)) as ReadonlyArray<string>)
      : [];
    const finished = new Set<string>(
      earlierFinished.filter((entry) => {
        if (scopedCommit === undefined) return true;
        const parsed = parseFinishedUnitKey(entry);
        return (
          parsed === undefined || parsed.outcome !== "failed" || parsed.commit === scopedCommit
        );
      }),
    );
    for (const unit of units) {
      const unitCommit = unit.commit !== "" ? unit.commit : scopedCommit;
      const keepFailure = scopedCommit === undefined || unitCommit === scopedCommit;
      const recorded = (unit.journeys ?? []).filter((member) => member.key !== "");
      if (recorded.length === 0) {
        if (unit.outcome !== "failed" || keepFailure) {
          finished.add(finishedUnitKey(unit.cacheKey, unit, unitCommit));
          if (isHarnessFileUnit(unit.cacheKey) && unit.outcome !== "unfinishable")
            for (const file of unit.file.split(admissionFileSeparator))
              finished.add(
                finishedUnitKey(
                  harnessFileRecordKey({
                    checkKey: unit.key,
                    file,
                    cell: unit.cell,
                    unitCacheKey: unit.cacheKey,
                  }),
                  unit,
                  unitCommit,
                ),
              );
        }
        continue;
      }
      const unitFailedBeforeRun =
        unit.outcome === "failed" &&
        (unit.journeys ?? []).every((member) => member.failedRuns === 0 && member.runs === 0);
      for (const member of recorded) {
        const cacheKey = journeyRecordKey({
          journeyKey: member.key,
          cell: unit.cell,
          unitKey: unit.key,
          part: unit.part,
          members: unit.journeys!.length,
        });
        if (member.failedRuns > 0 || unitFailedBeforeRun) {
          if (keepFailure)
            finished.add(
              finishedUnitKey(
                cacheKey,
                {
                  outcome: "failed",
                  runs: Math.max(member.runs, unitFailedBeforeRun ? unit.runs : 0),
                },
                unitCommit,
              ),
            );
        } else if (unit.outcome === "unfinishable")
          finished.add(finishedUnitKey(cacheKey, unit, unitCommit));
        else if (member.runs > 0)
          finished.add(
            finishedUnitKey(cacheKey, { outcome: "passed", runs: member.runs }, unitCommit),
          );
      }
    }
    yield* fs.writeFileString(finishedFile, JSON.stringify([...finished].toSorted()));
    yield* fs.makeDirectory(path.join(known, "journeys"), { recursive: true });
    const measured = new Map<string, { durationMs?: number; beforeMs?: number }>();
    for (const run of report?.journeys ?? [])
      for (const outcome of run.outcomes.filter((candidate) => candidate.status === "passed"))
        measured.set(outcome.journey, {
          ...measured.get(outcome.journey),
          [run.side === "after" ? "durationMs" : "beforeMs"]: outcome.durationMs,
        });
    for (const [journey, times] of measured) {
      const file = path.join(known, "journeys", `${journey}.json`);
      const earlier: { durationMs?: number; beforeMs?: number } = (yield* fs.exists(file))
        ? JSON.parse(yield* fs.readFileString(file))
        : {};
      const durationMs = times.durationMs ?? earlier.durationMs;
      if (durationMs === undefined) continue;
      const beforeMs = times.beforeMs ?? earlier.beforeMs;
      yield* fs.writeFileString(
        file,
        JSON.stringify({ journey, durationMs, ...(beforeMs === undefined ? {} : { beforeMs }) }),
      );
    }
    if (report?.timeline !== undefined) {
      const historyFile = path.join(known, machineHistoryFile);
      const earlier: MachineHistory = (yield* fs.exists(historyFile))
        ? JSON.parse(yield* fs.readFileString(historyFile))
        : {};
      const now = measuredMachineCosts({ timeline: report.timeline, runs: report.journeys ?? [] });
      yield* fs.writeFileString(
        historyFile,
        JSON.stringify(recordMachineRun(earlier, now, harnessKey)),
      );
    }
  });

export const recordBacklogUnits = (
  reports: string,
  known: string,
  harnessKey?: string,
  commit?: string,
) =>
  Effect.gen(function* () {
    const found = yield* readReports(reports);
    yield* recordKnown(known, undefined, found.units, found.tooBig, harnessKey, commit);
    return found.units.length;
  });

const recordUnits = Command.make(
  "record-units",
  {
    reports: Flag.Directory("reports", { mustExist: true }),
    known: Flag.String("known"),
    harnessKey: Flag.String("harness-key").pipe(Flag.withDefault("")),
    commit: Flag.String("commit").pipe(Flag.withDefault("")),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const recorded = yield* recordBacklogUnits(
        flags.reports,
        path.resolve(flags.known),
        flags.harnessKey === "" ? undefined : flags.harnessKey,
        flags.commit === "" ? undefined : flags.commit,
      );
      yield* Console.log(
        `gate: recorded ${recorded} admission unit${recorded === 1 ? "" : "s"} from the backlog into the known store, so the next plan finds them`,
      );
    }),
).pipe(
  Command.withDescription(
    "Record the backlog's admission units into the known store after the verdict, so the next plan does not schedule them again.",
  ),
);

const finish = Command.make(
  "finish",
  {
    reports: Flag.Directory("reports", { mustExist: true }),
    out: Flag.String("out"),
    evidenceMissing: Flag.Boolean("evidence-missing").pipe(Flag.withDefault(false)),
    evidenceIncomplete: Flag.String("evidence-incomplete").pipe(Flag.optional),
    plan: Flag.String("plan").pipe(Flag.optional),
    known: Flag.String("known").pipe(Flag.optional),
    publish: Flag.Boolean("publish").pipe(Flag.withDefault(false)),
  },
  (flags) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const found = yield* readReports(flags.reports);
      if (found.reports.length === 0) {
        yield* Console.log(
          `gate: no step reports arrived; a step job did not finish. See the run's jobs.${rerunNote(attemptOf(process.env))}`,
        );
        process.exitCode = 1;
        return;
      }
      const planFile = Option.getOrUndefined(flags.plan);
      const plan = planFile === undefined ? undefined : yield* readPlan(planFile);
      const merged = mergeReports(
        found.reports.map((entry) => entry.report),
        plan,
        found.units,
      );
      const github = yield* isGithubActions;
      const timeline = github
        ? yield* githubTimeline.pipe(
            Effect.tapError((error) => Console.log(`gate: ${error.message}`)),
            Effect.option,
          )
        : Option.none();
      const incompleteFile = Option.getOrUndefined(flags.evidenceIncomplete);
      const notDownloaded =
        incompleteFile === undefined
          ? []
          : (yield* fs.readFileString(incompleteFile))
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line !== "");
      if (notDownloaded.length > 0 && github)
        yield* Console.log(
          `::warning title=Evidence incomplete::${evidenceIncompleteLine(notDownloaded)}`,
        );
      const thisRun = github ? (yield* githubContext).run : undefined;
      const tests = merged.report.tests;
      let report: GateReport = {
        ...merged.report,
        ...(tests === undefined || plan === undefined
          ? {}
          : {
              tests: {
                ...tests,
                failures: tests.failures.map((failure) => {
                  const change = testChangeRelation({
                    file: failure.file,
                    changedFiles: plan.changedFiles,
                    workspaces: plan.workspaces ?? [],
                  });
                  return change === undefined ? failure : { ...failure, change };
                }),
              },
            }),
        ...(notDownloaded.length === 0 ? {} : { evidenceNotDownloaded: notDownloaded }),
        ...(thisRun === undefined ? {} : { run: thisRun }),
        ...(Option.isSome(timeline) ? { timeline: timeline.value } : {}),
      };
      const unprepared = noVerdictOf({
        missing: merged.missingMachines,
        timeline: Option.getOrUndefined(timeline),
        failedElsewhere: merged.failedElsewhere,
      });
      if (unprepared !== undefined) {
        const errors = new Map<string, string>();
        for (const machine of unprepared) {
          if (machine.id === undefined) continue;
          const error = yield* jobErrorOf(machine.id).pipe(
            Effect.tapError((failure) =>
              Console.log(
                `gate: the error of "${machine.job}" could not be read: ${String(failure)}`,
              ),
            ),
            Effect.option,
          );
          if (Option.isSome(error) && error.value !== undefined)
            errors.set(machine.job, error.value.split("\n")[0]!.slice(0, 300));
        }
        const message = noVerdictMessage({
          commit: plan?.commits.tested ?? "",
          unprepared,
          errors,
        });
        yield* fs.makeDirectory(flags.out, { recursive: true });
        yield* fs.writeFileString(path.join(flags.out, "no-verdict.txt"), message);
        yield* fs.writeFileString(
          path.join(flags.out, "no-verdict-status.txt"),
          noVerdictStatusOf(message),
        );
        if (github) {
          yield* Console.log(`::error title=${noVerdictTitles.notRun}::${message}`);
          yield* githubSummary(`### gate: no verdict\n\n${message}`);
        } else yield* Console.log(message);
        const context = github ? yield* githubContext : undefined;
        const token = yield* Config.Redacted("GITHUB_TOKEN").pipe(Config.option);
        if (
          flags.publish &&
          plan !== undefined &&
          context?.subject !== undefined &&
          context.run !== undefined &&
          Option.isSome(token)
        )
          yield* markNoVerdict({
            subject: context.subject,
            head: plan.commits.head,
            runUrl: context.run.url,
            message,
            access: {
              repository: yield* Config.NonEmptyString("GITHUB_REPOSITORY"),
              token: token.value,
              apiUrl: yield* Config.NonEmptyString("GITHUB_API_URL").pipe(
                Config.withDefault("https://api.github.com"),
              ),
            },
          }).pipe(
            Effect.andThen(
              fs.writeFileString(path.join(flags.out, proofStatusPostedFile), plan.commits.head),
            ),
            Effect.catch((error) =>
              Console.log(
                `::warning title=The no-verdict status could not be posted::${String(error).replaceAll("\n", " ")}`,
              ),
            ),
          );
        yield* writeReport(flags.out, {
          ...report,
          noVerdict: { cause: "machines not prepared", detail: message },
        });
        const knownHere = Option.getOrUndefined(flags.known);
        if (knownHere !== undefined)
          yield* recordKnown(
            path.resolve(knownHere),
            report,
            found.units,
            found.tooBig,
            plan?.journeys.harnessKey,
            plan?.commits.tested,
          );
        process.exitCode = 1;
        return;
      }
      if (merged.missing.length > 0)
        yield* Console.log(
          `gate: the ${merged.missing.join(", ")} job sent no report, so the gate fails.${rerunNote(attemptOf(process.env))}`,
        );
      const known = Option.getOrUndefined(flags.known);
      if (known !== undefined)
        yield* recordKnown(
          path.resolve(known),
          report,
          found.units,
          found.tooBig,
          plan?.journeys.harnessKey,
          plan?.commits.tested,
        );
      const context = github ? yield* githubContext : undefined;
      const runUrl = context?.run?.url ?? "";
      const evidence = path.join(flags.out, "..", "gate-evidence");
      yield* fs.remove(evidence, { recursive: true, force: true });
      yield* fs.makeDirectory(evidence, { recursive: true });
      if (plan !== undefined) {
        yield* Effect.sync(() =>
          assembleJourneyEvidence({
            plan,
            reports: flags.reports,
            out: evidence,
            runs: report.journeys ?? [],
            checks: checksOf(report, runUrl),
          }),
        );
        const moved: Array<string> = [];
        for (const journey of plan.journeys.planned)
          for (const entry of yield* fs.readDirectory(path.join(evidence, "items"))) {
            if (!entry.startsWith(`${journey.id}.`)) continue;
            const directory = path.join(evidence, "items", entry);
            const before = path.join(directory, "before-tree.txt");
            const after = path.join(directory, "after-tree.txt");
            if (!(yield* fs.exists(before)) || !(yield* fs.exists(after))) continue;
            const checkpoint = entry.slice(journey.id.length + 1);
            const changed =
              (yield* fs.readFileString(before)) !== (yield* fs.readFileString(after));
            if (changed && pairExpectationOf(journey, checkpoint) === "unchanged")
              moved.push(entry);
          }
        if (moved.length > 0) {
          const steps = [...report.steps, unexpectedStep(moved)];
          report = { ...report, steps, verdict: "fail" };
          yield* fs.writeFileString(
            path.join(evidence, "checks.json"),
            JSON.stringify(checksOf(report, runUrl)),
          );
        }
      } else {
        yield* fs.writeFileString(
          path.join(evidence, "plan.json"),
          JSON.stringify({ features: [], items: [] }),
        );
        yield* fs.writeFileString(
          path.join(evidence, "checks.json"),
          JSON.stringify(checksOf(report, runUrl)),
        );
      }
      yield* fs.makeDirectory(flags.out, { recursive: true });
      const late =
        report.timeline === undefined
          ? undefined
          : lateCause({
              timeline: report.timeline,
              decidedAt: yield* Clock.currentTimeMillis,
              limitMs: verdictTargetMs,
            });
      if (late !== undefined) {
        report = { ...report, late };
        if (github)
          yield* Console.log(`::warning title=The verdict is late::${late.replaceAll("\n", " ")}`);
      }
      const inputs = report.timeline === undefined ? undefined : inputsNoteOf(report.timeline);
      if (inputs !== undefined) {
        report = { ...report, inputs };
        if (github) yield* Console.log(`::warning title=Machine inputs::${inputs}`);
      }
      yield* writeReport(flags.out, report);
      yield* announce(report, github);
      if (report.timeline !== undefined) {
        report = {
          ...report,
          timeline: {
            ...report.timeline,
            verdictPostedAt: DateTime.formatIso(yield* DateTime.now),
          },
        };
        yield* writeReport(flags.out, report);
      }
      if (flags.publish && flags.evidenceMissing) {
        report = {
          ...report,
          proof: {
            stored: false,
            cause: "the forge could not return the evidence",
            detail: evidenceNotStoredDetail,
          },
        };
        yield* writeReport(flags.out, report);
        yield* fs.writeFileString(
          path.join(flags.out, notStoredStatusFile),
          evidenceNotStoredDescription,
        );
        yield* Console.log(`::error title=Proof not stored::${evidenceNotStoredDescription}`);
        yield* githubSummary(`\n### Proof not stored\n\n- ${evidenceNotStoredDescription}\n`);
        process.exitCode = 1;
      } else if (flags.publish && context !== undefined) {
        let diff: ContractDiff | undefined;
        for (const entry of found.reports) {
          const file = path.join(entry.directory, "contract-diff.json");
          if (diff === undefined && (yield* fs.exists(file)))
            diff = yield* Schema.decodeUnknownEffect(ContractDiffJson)(
              yield* fs.readFileString(file),
            );
        }
        const run = context.run;
        if (context.subject !== undefined && run !== undefined && diff !== undefined) {
          const bundle = path.join(flags.out, "..", "gate-bundle");
          yield* fs.remove(bundle, { recursive: true, force: true });
          const repository = yield* Config.NonEmptyString("GITHUB_REPOSITORY");
          const manifest = yield* buildBundle({
            evidenceDirectory: evidence,
            outputDirectory: bundle,
            repositoryDirectory: flags.out,
            repository,
            subject: context.subject,
            commits: {
              head: Schema.decodeSync(CommitSha)(report.commits.head),
              base: Schema.decodeSync(CommitSha)(report.commits.base),
              tested: Schema.decodeSync(CommitSha)(report.commits.tested),
            },
            run: {
              id: run.id,
              attempt: run.attempt,
              event: run.event,
              ref: run.ref,
              workflowRef: yield* Config.NonEmptyString("GITHUB_WORKFLOW_REF"),
              url: run.url,
            },
            contract: { computed: diff },
            gate: manifestGateOf(report),
            ...(plan === undefined
              ? {}
              : { plan: manifestPlanOf(plan), reports: { gate: report, plan } }),
          });
          const oidcUrl = yield* Config.String("ACTIONS_ID_TOKEN_REQUEST_URL").pipe(Config.option);
          const oidcToken = yield* Config.Redacted("ACTIONS_ID_TOKEN_REQUEST_TOKEN").pipe(
            Config.option,
          );
          const published = yield* publishGateBundle({
            directory: bundle,
            oidcRequest:
              Option.isSome(oidcUrl) && Option.isSome(oidcToken)
                ? { url: oidcUrl.value, token: oidcToken.value }
                : undefined,
            access: {
              repository,
              token: yield* Config.Redacted("GITHUB_TOKEN"),
              apiUrl: yield* Config.NonEmptyString("GITHUB_API_URL").pipe(
                Config.withDefault("https://api.github.com"),
              ),
            },
          });
          yield* Console.log(
            `proof: ${manifest.verdict}, ${published.stored ? `stored at ${published.viewer}` : `NOT stored (${published.notStored})`}; status ${published.statusProblem === undefined ? "posted" : `NOT posted (${published.statusProblem})`}; comment ${published.comment}; ${published.githubCalls} GitHub calls; comment updated after ${published.millisecondsToCommentUpdated} ms`,
          );
          yield* githubSummary(
            `\n### Proof ${manifest.verdict}\n\n- ${published.stored ? `Stored. Viewer: ${published.viewer}` : `Not stored: ${published.notStored}`}\n- Status: ${published.statusProblem === undefined ? "posted" : `could not be posted: ${published.statusProblem}`}\n- Comment: ${published.commentProblem === undefined ? published.comment : `could not be written: ${published.commentProblem}`}\n- GitHub API calls: ${published.githubCalls}\n`,
          );
          report = {
            ...report,
            proof:
              published.notStored === undefined
                ? { stored: true }
                : {
                    stored: false,
                    cause: "the store refused or failed",
                    detail: clipText(published.notStored),
                  },
          };
          yield* writeReport(flags.out, report);
          if (published.statusProblem === undefined)
            yield* fs.writeFileString(
              path.join(flags.out, proofStatusPostedFile),
              manifest.commits.head,
            );
          for (const [what, problem] of [
            ["The proof status could not be posted", published.statusProblem],
            ["The proof comment could not be written", published.commentProblem],
          ] as const)
            if (problem !== undefined) {
              yield* Console.log(`::error title=${what}::${problem.replaceAll("\n", " ")}`);
              process.exitCode = 1;
            }
        } else
          yield* Console.log(
            "proof: nothing to publish for this event (no pull request, rehearsal or default-branch target).",
          );
      }
      if (report.verdict === "fail") process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Merge the reports of one run into the gate's verdict, assemble the journeys' before and after, and publish it as proof.",
  ),
);

export const gateCommand = Command.make("gate").pipe(
  Command.withDescription("The one result a pull request must pass."),
  Command.withSubcommands([run, watch, journeysCommand, admission, finish, recordUnits]),
);
