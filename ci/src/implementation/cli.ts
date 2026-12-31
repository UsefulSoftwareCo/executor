import { fileURLToPath } from "node:url";
import { Clock, Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { deployBundlesSetting } from "@executor-js/hosted-cloud/deploy-bundles";
import { keptReleasesSetting } from "@executor-js/hosted-cloud/release";
import { GitObject, StageName } from "../contracts/deploy.ts";
import { alchemyDeploy } from "./alchemy.ts";
import {
  BuildSettings,
  buildBundles,
  currentTree,
  readManifest,
  repositoryRoot,
  restoreGenerated,
} from "./bundles.ts";
import { deploy, describe, describeRecord } from "./deploy.ts";
import { fetchBundles } from "./github.ts";
import { probe } from "./probe.ts";
import { latestServing } from "./records.ts";
import { rollback } from "./rollback.ts";
import { checkVersions } from "./versions.ts";
import { output } from "./run.ts";

const stage = Flag.String("stage").pipe(Flag.withSchema(StageName));
const defaultBundles = fileURLToPath(new URL(".local/deploy-bundles", repositoryRoot));
const out = Flag.String("out").pipe(Flag.withDefault(defaultBundles));
const settingsFile = Flag.String("settings").pipe(Flag.optional);
const bundles = Flag.String("bundles").pipe(Flag.optional);

const landingTime = (value: string) =>
  /^\d+$/u.test(value) ? new Date(Number(value) * 1000).toISOString() : value;

const readSettings = (file: Option.Option<string>) =>
  Option.match(file, {
    onNone: () => Effect.succeed<BuildSettings>({ config: {}, site: {} }),
    onSome: (name) =>
      Effect.flatMap(FileSystem.FileSystem, (fs) => fs.readFileString(name)).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(BuildSettings))),
      ),
  });

const buildCommand = Command.make(
  "build",
  { stage, out, settings: settingsFile },
  ({ stage, out, settings }) =>
    Effect.gen(function* () {
      const manifest = yield* buildBundles({ stage, out }, yield* readSettings(settings));
      yield* Console.log(
        JSON.stringify({
          tree: manifest.tree,
          stage: manifest.stage,
          site: manifest.site.hash,
          workers: Object.fromEntries(
            Object.entries(manifest.workers).map(([id, worker]) => [id, worker.hash.slice(0, 12)]),
          ),
          seconds: manifest.seconds,
        }),
      );
    }),
);

const fetchCommand = Command.make("fetch", { stage, out }, ({ stage, out }) =>
  Effect.gen(function* () {
    const tree = yield* currentTree;
    const fetched = yield* fetchBundles(stage, tree, out);
    yield* Console.log(
      Option.isSome(fetched)
        ? `Fetched the bundles for tree ${tree} built by run ${fetched.value.run}.`
        : `No bundle artifact for tree ${tree} was found: none was built for it, or it has expired, or GitHub removed it when every job of its run was re-run.`,
    );
  }),
);

const deployCommand = Command.make(
  "deploy",
  {
    stage,
    bundles,
    branch: Flag.String("branch").pipe(Flag.withDefault("main")),
    githubOutage: Flag.Boolean("github-outage-rebuild-locally").pipe(
      Flag.withDescription(
        "During a GitHub outage, confirm a fresh v2 build at a terminal on your Mac.",
      ),
      Flag.withDefault(false),
    ),
    artifacts: Flag.Boolean("from-artifacts").pipe(Flag.withDefault(false)),
    landedAt: Flag.String("landed-at").pipe(Flag.optional),
    recordFile: Flag.String("record-file").pipe(
      Flag.withDescription("Also write this run's own deploy record to this file"),
      Flag.optional,
    ),
  },
  ({ stage, bundles, branch, artifacts, githubOutage, landedAt, recordFile }) =>
    deploy({
      stage,
      branch,
      bundles: Option.getOrNull(bundles),
      artifactRun: artifacts,
      githubOutage,
      landedAt: Option.getOrNull(Option.map(landedAt, landingTime)),
      recordFile: Option.getOrNull(recordFile),
    }).pipe(Effect.flatMap((record) => (record === null ? Effect.void : describe(record)))),
);

const probeCommand = Command.make(
  "probe",
  {
    stage,
    commit: Flag.String("commit").pipe(Flag.withSchema(GitObject), Flag.optional),
    timeout: Flag.Int("timeout").pipe(Flag.withDefault(120)),
  },
  ({ stage, commit, timeout }) =>
    Effect.gen(function* () {
      const record = yield* latestServing(stage);
      if (Option.isNone(record)) return yield* Console.error(`${stage} has no deploy record.`);
      if (Option.isSome(commit) && commit.value !== record.value.commit)
        return yield* Console.error(
          `${stage}'s latest record is ${record.value.commit}, not ${commit.value}; nothing to compare against.`,
        );
      const expected = Object.fromEntries(
        Object.entries(record.value.workers).map(([id, worker]) => [id, worker.release]),
      );
      const served = yield* probe(stage, expected, {
        timeoutSeconds: timeout,
        since: yield* Clock.currentTimeMillis,
      });
      yield* Console.log(JSON.stringify({ commit: record.value.commit, ...served.result }));
    }),
);

const planCommand = Command.make("plan", { stage, bundles }, ({ stage, bundles }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const directory = path.resolve(Option.getOrElse(bundles, () => defaultBundles));
    const manifest = yield* readManifest(directory);
    const record = yield* latestServing(stage);
    if (Option.isNone(record)) return yield* Console.error(`${stage} has no deploy record.`);
    if (manifest.tree !== record.value.tree)
      return yield* Console.error(
        `The bundles are for tree ${manifest.tree}; ${stage} serves ${record.value.tree}.`,
      );
    yield* restoreGenerated(directory);
    const kept = Object.fromEntries(
      Object.entries(record.value.workers)
        .filter(([, worker]) => worker.release !== record.value.commit)
        .map(([id, worker]) => [id, worker.release]),
    );
    const result = yield* alchemyDeploy(
      stage,
      {
        [deployBundlesSetting]: directory,
        [keptReleasesSetting]: JSON.stringify(kept),
        EXECUTOR_BUILD_VERSION: record.value.commit,
      },
      { dryRun: true },
    );
    yield* Console.log(JSON.stringify(result));
  }),
);

const rollbackCommand = Command.make(
  "rollback",
  { stage, to: Flag.String("to").pipe(Flag.withSchema(GitObject), Flag.optional) },
  ({ stage, to }) =>
    rollback({ stage, to: Option.getOrNull(to) }).pipe(
      Effect.flatMap((record) => Console.log(JSON.stringify(describeRecord(record)))),
    ),
);

const versionsCommand = Command.make(
  "check",
  {
    stage,
    bundles: Flag.String("bundles").pipe(Flag.withDefault(defaultBundles)),
    label: Flag.String("label").pipe(Flag.withDefault("pre-merge version check")),
  },
  ({ stage, bundles, label }) =>
    checkVersions({ stage, bundles, label }).pipe(
      Effect.flatMap((checks) => Console.log(JSON.stringify(checks))),
    ),
);

const recordCommand = Command.make("record", { stage }, ({ stage }) =>
  Effect.gen(function* () {
    const record = yield* latestServing(stage);
    yield* Console.log(
      Option.isNone(record)
        ? `${stage} has no deploy record.`
        : JSON.stringify(record.value, null, 2),
    );
  }),
);

const headCommand = Command.make("head", {}, () =>
  Effect.flatMap(output("git", ["rev-parse", "HEAD", "HEAD^{tree}"]), Console.log),
);

export const cloudCommand = Command.make("cloud").pipe(
  Command.withDescription("Build, plan, deploy, probe, roll back and record Executor Cloud."),
  Command.withSubcommands([
    Command.make("bundles").pipe(Command.withSubcommands([buildCommand, fetchCommand])),
    deployCommand,
    probeCommand,
    planCommand,
    rollbackCommand,
    Command.make("versions").pipe(Command.withSubcommands([versionsCommand])),
    recordCommand,
    headCommand,
  ]),
);
