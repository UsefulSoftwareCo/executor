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
import { isProofCode } from "../../contracts/gate-paths.ts";
import { ContractDiff } from "../../contracts/proof-manifest.ts";
import { contractDiff, git } from "../proof-git.ts";
import { markPending } from "../proof-publish.ts";
import { localContext, resolveCommits, type ForgeContext } from "./forge.ts";
import {
  githubAnnotation,
  githubContext,
  githubGroup,
  githubOutputs,
  githubSummary,
  isGithubActions,
} from "./forge-github.ts";
import { testRoots, workingTree, workspaceGraph } from "./inputs.ts";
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
import type { MissingMachine } from "./no-verdict.ts";
import { blocks, renderMarkdown, renderText, stepPassed, verdictOf } from "./report.ts";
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

export const evidenceIncompleteLine = (names: ReadonlyArray<string>) =>
  `GitHub could not return the evidence of ${names.length} journey machine${names.length === 1 ? "" : "s"} (${names.join(", ")}), each after its own retries and a second pass; the proof is stored with every other machine's evidence, and the journeys of these machines show as evidence missing.`;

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

export const gateCommand = Command.make("gate").pipe(
  Command.withDescription("Run groups of checks, tests and journeys."),
  Command.withSubcommands([run, watch, journeysCommand]),
);
