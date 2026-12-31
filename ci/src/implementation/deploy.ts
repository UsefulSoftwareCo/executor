import { productionStage } from "@executor-js/hosted-cloud/stage";
import { receiptSetting } from "@executor-js/hosted-cloud/production-deploy";
import { prepareDeploy } from "./production-deploy.ts";
import { Clock, Console, Effect, Fiber, Option, Path, Schedule } from "effect";
import {
  deployBundlesSetting,
  sameWorkerBundleSettings,
  siteDirectory,
  workerBundleSettingsFrom,
  workerCarryingTheAppsFramework,
  workersCarryingTheSite,
  type DeployBundleManifest,
} from "@executor-js/hosted-cloud/deploy-bundles";
import { keptReleasesSetting, objectHosts } from "@executor-js/hosted-cloud/release";
import {
  DeployFailed,
  DeployRefused,
  type BundleSource,
  type DeployedWorker,
  type DeployRecord,
  type DeployRequest,
} from "../contracts/deploy.ts";
import { alchemyDeploy, analyticsDeploy, workerScripts } from "./alchemy.ts";
import {
  buildBundles,
  ensureCleanTree,
  hashDirectory,
  readManifest,
  repositoryRoot,
  restoreGenerated,
} from "./bundles.ts";
import { activeVersion } from "./cloudflare.ts";
import { followUp } from "./follow-up.ts";
import { branchTip, descends, fetchBundles, pushedAt, pushedTo } from "./github.ts";
import { awaitObjects, keepObjectsBusy, objectsWatch, probe } from "./probe.ts";
import { completeRecord, latestServing, writeRecord } from "./records.ts";
import { rollbackTo } from "./rollback.ts";
import { reportOutcome, writeRecordFile } from "./summary.ts";
import { deployInNewProgram, tipTakenOver } from "./take-over.ts";
import { isoNow, makePhases, output, run, runUrl } from "./run.ts";

const identityHash = (id: string, worker: string, manifest: DeployBundleManifest) =>
  [
    worker,
    ...(workersCarryingTheSite.has(id) ? [manifest.site.hash] : []),
    ...(id === workerCarryingTheAppsFramework ? [manifest.apps.digest] : []),
  ].join("+");

const describeSettings = (settings: Readonly<Record<string, string>>) =>
  Object.keys(settings).length === 0
    ? "no new-format app settings"
    : Object.entries(settings)
        .map(([name, value]) => `${name}=${value}`)
        .join(", ");

const probeSeconds = 60;
const objectsSeconds = 330;

const rollbackCommand = (stage: string) => `bun run ci cloud rollback --stage ${stage}`;

const contains = (newer: string, older: string, otherwise = "") =>
  descends(older, newer).pipe(
    Effect.catchTag("AncestryUnknown", (error) =>
      Effect.fail(
        new DeployRefused({
          message: `Could not tell whether ${newer} contains ${older}: ${error.message}. Nothing was deployed, because a wrong guess could put an older or unmerged version live. Run this deploy again. If it still cannot tell, run \`git fetch origin\` in the checkout first, with \`--unshallow\` if it is shallow${otherwise}.`,
        }),
      ),
    ),
  );

// external: right after a push GitHub can still name the tip from before it, so a tip without the commit is read again,
// and so is one that could not be read. A tip that stays unreadable is "", for a commit known to be on the branch.
const branchTipHolding = (branch: string, commit: string, knownOnBranch: boolean) =>
  Effect.gen(function* () {
    for (let reads = 1; ; reads += 1) {
      const tip = yield* branchTip(branch);
      if (tip === commit || (tip !== "" && (yield* contains(tip, commit)))) return tip;
      if (reads === 3) {
        if (tip !== "")
          return yield* new DeployRefused({
            message: `${commit} is not on ${branch}, whose tip is ${tip}, so nothing was deployed. Merge it first, or name the branch that holds it with \`--branch\`. If it was pushed only just now, run this deploy again.`,
          });
        if (knownOnBranch || (yield* pushedTo(branch, commit))) return tip;
        return yield* new DeployRefused({
          message: `${branch} could not be read, so nobody can tell whether it holds ${commit}. Nothing was deployed. Run this deploy again.`,
        });
      }
      yield* Effect.sleep("5 seconds");
    }
  });

const fetchTip = (tip: string) =>
  run("confirm", "git", [
    "fetch",
    "--quiet",
    "--no-tags",
    "--filter=blob:none",
    "origin",
    tip,
  ]).pipe(
    Effect.timeoutOrElse({
      duration: "2 minutes",
      orElse: () =>
        Effect.fail(
          new DeployFailed({ phase: "confirm", message: "git fetch took longer than 2 minutes" }),
        ),
    }),
    Effect.retry({ times: 2, schedule: Schedule.spaced("5 seconds") }),
  );

const deployOnce = (request: DeployRequest, takenOver: string | null) =>
  Effect.gen(function* () {
    const startedAtMillis = yield* Clock.currentTimeMillis;
    const startedAt = new Date(startedAtMillis).toISOString();
    const since = request.landedAt === null ? startedAtMillis : Date.parse(request.landedAt);
    const phases = yield* makePhases;
    const path = yield* Path.Path;
    const commit = yield* output("git", ["rev-parse", "HEAD"]);
    const tree = yield* output("git", ["rev-parse", "HEAD^{tree}"]);

    const root = yield* path.fromFileUrl(repositoryRoot);
    const deployAnalytics = analyticsDeploy(request.stage).pipe(
      Effect.mapError(
        (error) =>
          new DeployFailed({
            phase: "deploy",
            message: `the PostHog stack's deploy failed before the Workers deployed (${error.message})`,
          }),
      ),
    );
    const buildForDeploy = (directory: string) =>
      Effect.gen(function* () {
        yield* run("bundles", "bun", ["install", "--frozen-lockfile"], {
          cwd: root,
          env: { ELECTRON_SKIP_BINARY_DOWNLOAD: "1" },
        });
        const config: Record<string, string> = {};
        if (
          request.stage === productionStage &&
          (request.githubOutage || process.env.EXECUTOR_CLOUD_RELEASE_NOTES_FILE === undefined)
        ) {
          const notesFile = request.githubOutage
            ? path.join(directory, "..", "cloud-release-notes.json")
            : path.join(root, ".local/cloud-release-notes.json");
          yield* run(
            "bundles",
            "node",
            ["scripts/releases/release-notes.ts", "--cloud", notesFile, "--to", commit],
            { cwd: root },
          );
          config.EXECUTOR_CLOUD_RELEASE_NOTES_FILE = notesFile;
        }
        yield* ensureCleanTree;
        if (!request.githubOutage) yield* deployAnalytics;
        yield* buildBundles(
          { stage: request.stage, out: directory },
          { config, site: {} },
          { liveState: true },
        );
      });

    const local = yield* prepareDeploy(
      request,
      root,
      process.env,
      process.platform,
      buildForDeploy,
    );

    const { previous, superseded, tip } = yield* phases.timed("confirm")(
      Effect.gen(function* () {
        const previous = yield* latestServing(request.stage);
        const tip =
          local === null
            ? yield* branchTipHolding(request.branch, commit, takenOver === commit)
            : "";
        const superseded = tip !== commit && tip !== "";
        if (
          !superseded &&
          Option.isSome(previous) &&
          !(yield* contains(
            commit,
            previous.value.commit,
            `, or roll back to a version that ${commit} contains, with \`${rollbackCommand(request.stage)} --to <commit>\``,
          ))
        )
          return yield* new DeployRefused({
            message: `${request.stage} serves ${previous.value.commit}, which ${commit} does not contain, so nothing was deployed: a deploy never moves a stage backwards. To serve an older version, use \`${rollbackCommand(request.stage)}\`. If ${previous.value.commit} was never merged or its branch was rewritten, first roll back to a version that ${commit} contains, with \`--to <commit>\`, then run this deploy again; a stage that never served one needs a new name.${tip === "" && local === null ? ` ${request.branch} could not be read just now; to deploy its newest commit, run this deploy again.` : ""}`,
          });
        return { previous, superseded, tip };
      }),
    );
    const deploying = workerBundleSettingsFrom(process.env);
    const record = (fields: Partial<DeployRecord>) =>
      Effect.gen(function* () {
        const value: DeployRecord = {
          format: 2,
          stage: request.stage,
          commit,
          tree,
          settings: deploying,
          outcome: "serving",
          landedAt: request.landedAt,
          startedAt,
          servingAt: null,
          finishedAt: yield* isoNow,
          bundles: null,
          phases: yield* phases.all,
          site: { hash: "" },
          workers: {},
          alchemy: null,
          probe: null,
          objects: null,
          failure: null,
          rollbackOf: null,
          supersededBy: null,
          runUrl: yield* runUrl,
          ...fields,
        };
        yield* writeRecord(value);
        return value;
      });
    if (
      Option.isSome(previous) &&
      previous.value.commit === commit &&
      sameWorkerBundleSettings(previous.value.settings ?? {}, deploying)
    ) {
      yield* Console.log(
        `${request.stage} already serves ${commit} (${describeSettings(deploying)}); nothing to deploy.`,
      );
      return previous.value;
    }
    if (superseded) {
      if (request.artifactRun)
        yield* fetchTip(tip).pipe(
          Effect.catch((error) =>
            Effect.fail(
              new DeployRefused({
                message: `${request.branch} moved past ${commit} to ${tip}, which could not be fetched (${error.message}). Nothing was deployed. GitHub may have cancelled the deploy of ${tip} in favour of this run, so run this one again, or start the workflow on ${request.branch}.`,
              }),
            ),
          ),
        );
      const passed = yield* record({ outcome: "superseded", supersededBy: tip });
      if (!request.artifactRun) {
        yield* Console.log(
          `${request.branch} moved past ${commit}; the deploy of ${tip} serves this change.`,
        );
        yield* reportOutcome(passed, null, request.recordFile);
        return passed;
      }
      yield* Console.log(
        `${request.branch} moved past ${commit}; deploying ${tip}, which contains it, in this run.`,
      );
      yield* run("confirm", "git", ["checkout", "--quiet", "--detach", tip]);
      return { takeover: tip } as const;
    }

    const recordFailure = (error: DeployFailed) =>
      Effect.gen(function* () {
        const failed = yield* record({ outcome: "failed", failure: error.message });
        yield* reportOutcome(failed, null, request.recordFile);
        return yield* error;
      });
    const { directory, source } = yield* phases
      .timed("bundles")(
        Effect.gen(function* () {
          if (local !== null)
            return { directory: local.directory, source: "built-at-deploy" as BundleSource };
          if (request.bundles !== null)
            return { directory: path.resolve(request.bundles), source: "prebuilt" as BundleSource };
          const directory = path.join(root, ".local/deploy-bundles");
          if (request.artifactRun) {
            const fetched = yield* fetchBundles(request.stage, tree, directory);
            if (Option.isSome(fetched)) {
              const { builtWith } = yield* readManifest(directory);
              if (sameWorkerBundleSettings(builtWith, deploying)) {
                yield* Console.log(
                  `Using the bundles run ${fetched.value.run} built for tree ${tree}.`,
                );
                return { directory, source: "prebuilt" as BundleSource };
              }
              yield* Console.log(
                `The bundles run ${fetched.value.run} built for tree ${tree} were built with ${describeSettings(builtWith)}, and this deploy has ${describeSettings(deploying)}; building them again.`,
              );
            }
          }
          yield* Console.log(
            `No bundle artifact for tree ${tree} was found${request.artifactRun ? ": none was built for it, or it has expired, or GitHub removed it when every job of its run was re-run" : ""}; installing every workspace package and building them now.`,
          );
          yield* buildForDeploy(directory);
          return { directory, source: "built-at-deploy" as BundleSource };
        }),
      )
      .pipe(Effect.catchTag("DeployFailed", recordFailure));
    const manifest = yield* readManifest(directory);
    if (manifest.tree !== tree || manifest.stage !== request.stage)
      return yield* new DeployRefused({
        message: `The bundles in ${directory} were built for ${manifest.stage} at tree ${manifest.tree}, not ${request.stage} at ${tree}.`,
      });
    if (!sameWorkerBundleSettings(manifest.builtWith, deploying))
      return yield* new DeployRefused({
        message: `The bundles in ${directory} were built with ${describeSettings(manifest.builtWith)}, and this deploy has ${describeSettings(deploying)}. Build them again with the settings this deploy uses.`,
      });
    const siteHash = yield* hashDirectory(path.join(directory, siteDirectory));
    if (siteHash !== manifest.site.hash)
      return yield* new DeployRefused({
        message: `The site in ${directory} hashes to ${siteHash}, not the ${manifest.site.hash} its manifest records; the bundles lost or changed files on the way here.`,
      });
    yield* restoreGenerated(directory);
    if (source === "prebuilt" || local !== null)
      yield* deployAnalytics.pipe(Effect.catchTag("DeployFailed", recordFailure));

    const workers: Record<string, DeployedWorker> = {};
    const kept: Record<string, string> = {};
    for (const [id, worker] of Object.entries(manifest.workers)) {
      const hash = identityHash(id, worker.hash, manifest);
      const before = Option.getOrUndefined(previous)?.workers[id];
      const release = before !== undefined && before.hash === hash ? before.release : commit;
      if (release !== commit) kept[id] = release;
      workers[id] = { hash, release };
    }

    const objectsExpected = Object.fromEntries(
      Object.entries(objectHosts).flatMap(([object, host]) =>
        workers[host]?.release === commit ? [[object, commit] as const] : [],
      ),
    );
    const watch = yield* objectsWatch(request.stage, objectsExpected, since);
    const busy =
      Object.keys(objectsExpected).length === 0
        ? Option.none()
        : Option.some(yield* Effect.forkChild(keepObjectsBusy(watch)));

    const expected = Object.fromEntries(
      Object.entries(workers).map(([id, worker]) => [id, worker.release]),
    );
    const restore = (failure: string) =>
      Effect.gen(function* () {
        if (Option.isSome(busy)) yield* Fiber.interrupt(busy.value);
        const failed = yield* record({
          outcome: "failed",
          bundles: source,
          site: { hash: manifest.site.hash },
          workers,
          failure,
        });
        yield* Console.error(`${request.stage} did not serve ${commit}: ${failure}`);
        if (Option.isNone(previous)) {
          yield* reportOutcome(failed, null, request.recordFile);
          return yield* new DeployFailed({
            phase: "probe",
            message: `${failure} There is no earlier serving record to restore.`,
          });
        }
        const restored = yield* rollbackTo(previous.value, commit);
        yield* reportOutcome(failed, restored, request.recordFile);
        return yield* new DeployFailed({
          phase: "probe",
          message: `${failure} ${request.stage} serves ${previous.value.commit} again (${restored.moved.length} Workers re-activated).`,
        });
      });

    const alchemy = yield* phases
      .timed("deploy")(
        alchemyDeploy(request.stage, {
          [deployBundlesSetting]: directory,
          ...(local === null ? {} : { [receiptSetting]: local.receipt }),
          [keptReleasesSetting]: JSON.stringify(kept),
          EXECUTOR_BUILD_VERSION: commit,
        }),
      )
      .pipe(
        Effect.catchTag("DeployFailed", (error) =>
          restore(`alchemy deploy failed: ${error.message}.`),
        ),
      );

    const served = yield* phases
      .timed("probe")(
        probe(request.stage, expected, {
          timeoutSeconds: probeSeconds,
          since: yield* Clock.currentTimeMillis,
        }),
      )
      .pipe(
        Effect.catchTag("ProbeTimedOut", (error) =>
          restore(`The outside probe saw no full match within ${probeSeconds}s (${error.last}).`),
        ),
      );
    const servingAt = new Date(served.servingAt).toISOString();
    const servingAfterSeconds = Math.round(served.servingAt - since) / 1000;
    yield* Console.log(
      `${request.stage} serves ${commit} ${servingAfterSeconds}s after ${request.landedAt === null ? "the deploy started" : "it landed"}.`,
    );

    yield* phases.timed("versions")(
      Effect.gen(function* () {
        const scripts = yield* workerScripts(request.stage);
        yield* Effect.forEach(
          Object.keys(workers),
          (id) =>
            Effect.gen(function* () {
              const script = scripts[id];
              const current = workers[id];
              if (script === undefined || current === undefined) return;
              const version = yield* activeVersion(script);
              workers[id] = { ...current, script, version };
            }),
          { concurrency: "unbounded" },
        );
      }),
    );
    const written = yield* phases.timed("record")(
      record({
        servingAt,
        bundles: source,
        site: { hash: manifest.site.hash },
        workers,
        alchemy,
        probe: { ...served.result, servingAfterSeconds },
      }),
    );
    yield* phases.timed("follow-up")(
      followUp(written, directory).pipe(
        Effect.catchCause((cause) =>
          Console.error(`A follow-up step failed and did not affect serving: ${String(cause)}`),
        ),
      ),
    );
    yield* writeRecordFile(written, request.recordFile);
    if (Option.isNone(busy)) {
      yield* reportOutcome(written, null, request.recordFile);
      return written;
    }
    const objects = yield* phases.timed("objects")(
      awaitObjects(watch, {
        hosts: objectHosts,
        since,
        deadline: served.servingAt + objectsSeconds * 1000,
        superseded:
          local !== null
            ? Effect.succeed(false)
            : branchTip(request.branch).pipe(
                Effect.map((tip) => tip !== "" && tip !== commit),
                Effect.orElseSucceed(() => false),
              ),
      }),
    );
    yield* Fiber.interrupt(busy.value);
    const completed = { ...written, objects, phases: yield* phases.all };
    yield* completeRecord(completed);
    yield* reportOutcome(completed, null, request.recordFile);
    return completed;
  });

export const deployGoingOn = <A, E, R>(
  request: DeployRequest,
  goOn: (request: DeployRequest, tip: string) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const result = yield* deployOnce(request, yield* tipTakenOver);
    if (!("takeover" in result)) return result;
    const landedAt = yield* pushedAt(request.branch, result.takeover);
    return yield* goOn({ ...request, landedAt }, result.takeover);
  }).pipe(Effect.scoped);

export const deploy = (request: DeployRequest) => deployGoingOn(request, deployInNewProgram);

export const describeRecord = (record: DeployRecord) => ({
  stage: record.stage,
  commit: record.commit,
  outcome: record.outcome,
  bundles: record.bundles,
  landedAt: record.landedAt,
  servingAt: record.servingAt,
  landedToServingSeconds:
    record.landedAt === null || record.servingAt === null
      ? null
      : (Date.parse(record.servingAt) - Date.parse(record.landedAt)) / 1000,
  phases: Object.fromEntries(record.phases.map((phase) => [phase.phase, phase.seconds])),
  plan: record.alchemy?.plan ?? null,
  changed: record.alchemy?.changed ?? [],
  releases: Object.fromEntries(
    Object.entries(record.workers).map(([id, worker]) => [id, worker.release.slice(0, 10)]),
  ),
  unobservable: record.probe?.unobservable ?? [],
  objects:
    record.objects === null
      ? null
      : {
          servingAfterSeconds: record.objects.servingAfterSeconds,
          stoppedBecause: record.objects.stoppedBecause,
          adopted: Object.fromEntries(
            Object.entries(record.objects.adopted).map(([name, seen]) => [
              name,
              seen.servingAfterSeconds,
            ]),
          ),
          waiting: record.objects.waiting,
        },
  failure: record.failure,
});

export const describe = (record: DeployRecord) =>
  Console.log(JSON.stringify(describeRecord(record)));
