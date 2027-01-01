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
  GatePlanJson,
  GateReportJson,
  MachineGroup,
  StepId,
  gateReportVersion,
  type GatePlan,
  type GateReport,
  type StepResult,
} from "../../contracts/gate.ts";
import { isProofCode, verdictTargetMs } from "../../contracts/gate-paths.ts";
import { attemptOf } from "./attempt-clock.ts";
import { testChangeRelation } from "./change-relation.ts";
import { machineHistoryFile } from "./plan.ts";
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
import { assembleJourneyEvidence, manifestPlanOf } from "./journey-evidence.ts";
import { packPassedEvidence, passedEvidenceDays, roundPassed } from "./passed-evidence.ts";
import {
  journeyStepId,
  journeyStepResult,
  journeyStepTitle,
  runJourneys,
  runLogged,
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
      const done = yield* runJourneys({ root, plan, shard: flags.shard, out });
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
      });
      const report: GateReport = {
        ...(yield* baseReport(prepared, startedIso, startedAt)),
        group: "journeys",
        steps: [step],
        journeys: [done.sideRun],
        verdict: stepPassed(step) ? "pass" : "fail",
      };
      yield* writeReport(out, report);
      yield* announce(report, yield* isGithubActions);
      if ((yield* isGithubActions) && roundPassed(report)) {
        const passed = yield* fs.makeTempDirectory({ prefix: "gate-passed-evidence-" });
        yield* Effect.sync(() => packPassedEvidence({ from: out, to: passed, plan }));
        yield* githubOutputs({ evidence: passed, "evidence-days": String(passedEvidenceDays) });
      }
      if (report.verdict === "fail") process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Build the change and run this machine's planned journeys on it, in the pinned browser image.",
  ),
);

const readReports = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const reports: Array<{ readonly report: GateReport; readonly directory: string }> = [];
    for (const entry of yield* fs.readDirectory(directory, { recursive: true })) {
      const file = path.join(directory, entry);
      const name = path.basename(entry);
      if (name === "report.json" && !entry.includes(`evidence${path.sep}`))
        reports.push({
          report: yield* Schema.decodeUnknownEffect(GateReportJson)(yield* fs.readFileString(file)),
          directory: path.dirname(file),
        });
    }
    return reports;
  });

const missingStep = (id: string, title: string): StepResult => ({
  id: Schema.decodeSync(StepId)(id),
  title,
  group: "journeys",
  outcome: "not-run",
  startedAtMs: 0,
  durationMs: 0,
  inputs: { key: "", fineKey: "", fineWouldReuse: false },
  reproduce: "",
  next: `This machine sent no report, so its journeys did not run. See the run's jobs.`,
});

export const mergeReports = (reports: ReadonlyArray<GateReport>, plan: GatePlan | undefined) => {
  const first = reports.find((report) => report.group === "checks") ?? reports[0]!;
  const order = new Map(gateSteps.map((step, index) => [step.id as string, index]));
  const byId = new Map<string, StepResult>();
  for (const report of reports)
    for (const step of report.steps) {
      const existing = byId.get(step.id);
      if (existing === undefined || (stepPassed(existing) && !stepPassed(step)))
        byId.set(step.id, step);
    }
  const missing = [
    "checks",
    "tests",
    ...(plan?.hosted.planned === true ? ["hosted"] : []),
    ...(plan?.appsNext?.planned === true ? ["apps-next"] : []),
  ].filter((group) => !reports.some((report) => report.group === group));
  const silentMachines: Array<{ readonly id: string; readonly shard: number }> = [];
  for (const { index: shard } of plan?.journeys.shards ?? []) {
    const id = journeyStepId(shard);
    if (byId.has(id)) continue;
    silentMachines.push({ id, shard });
    byId.set(id, missingStep(id, journeyStepTitle(shard)));
  }
  const steps = [...byId.values()].sort(
    (left, right) =>
      (order.get(left.id) ?? 99) - (order.get(right.id) ?? 99) || left.id.localeCompare(right.id),
  );
  const tests = reports.find((report) => report.tests !== undefined)?.tests;
  const journeys = reports.flatMap((report) => report.journeys ?? []);
  const partial = { steps, ...(tests === undefined ? {} : { tests }) };
  const { group: _group, ...shared } = first;
  const report: GateReport = {
    ...shared,
    totalMs: Math.max(...reports.map((candidate) => candidate.totalMs)),
    ...partial,
    ...(journeys.length === 0 ? {} : { journeys }),
    verdict: missing.length > 0 ? "fail" : verdictOf(partial),
  };
  const silent = new Set(silentMachines.map((machine) => machine.id));
  const failedElsewhere =
    steps.some((step) => !silent.has(step.id) && blocks(step) && !stepPassed(step)) ||
    (tests !== undefined && (tests.failed > 0 || tests.breaches.length > 0));
  const missingMachines: ReadonlyArray<MissingMachine> = [
    ...missing.map((group) => ({ label: `the ${group} job's steps`, jobPrefix: group })),
    ...silentMachines.map((machine) => ({
      label: `the journeys of machine ${machine.shard}`,
      jobPrefix: `journeys after ${machine.shard}`,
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

const recordKnown = (known: string, report: GateReport, harnessKey?: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.join(known, "journeys"), { recursive: true });
    for (const run of report.journeys ?? [])
      for (const outcome of run.outcomes.filter((candidate) => candidate.status === "passed"))
        yield* fs.writeFileString(
          path.join(known, "journeys", `${outcome.journey}.json`),
          JSON.stringify({ journey: outcome.journey, durationMs: outcome.durationMs }),
        );
    if (report.timeline !== undefined) {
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
      if (found.length === 0) {
        yield* Console.log(
          `gate: no step reports arrived; a step job did not finish. See the run's jobs.${rerunNote(attemptOf(process.env))}`,
        );
        process.exitCode = 1;
        return;
      }
      const planFile = Option.getOrUndefined(flags.plan);
      const plan = planFile === undefined ? undefined : yield* readPlan(planFile);
      const merged = mergeReports(
        found.map((entry) => entry.report),
        plan,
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
          yield* recordKnown(path.resolve(knownHere), report, plan?.journeys.harnessKey);
        process.exitCode = 1;
        return;
      }
      if (merged.missing.length > 0)
        yield* Console.log(
          `gate: the ${merged.missing.join(", ")} job sent no report, so the gate fails.${rerunNote(attemptOf(process.env))}`,
        );
      const known = Option.getOrUndefined(flags.known);
      if (known !== undefined)
        yield* recordKnown(path.resolve(known), report, plan?.journeys.harnessKey);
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
        for (const entry of found) {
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
    "Merge the reports of one run into the gate's verdict, assemble the journeys' evidence, and publish it as proof.",
  ),
);

export const gateCommand = Command.make("gate").pipe(
  Command.withDescription("The one result a pull request must pass."),
  Command.withSubcommands([run, watch, journeysCommand, finish]),
);
