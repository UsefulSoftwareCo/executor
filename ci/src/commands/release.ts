import { fileURLToPath } from "node:url";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { objectKey, storePrefixes } from "../contracts/product-store.ts";
import { ProductStore } from "../contracts/store.ts";
import {
  Candidate,
  candidateCadence,
  DestinationName,
  releaseEnvironments,
  retiredReleaseEnvironment,
  Phase,
  PublicationLock,
  ReleaseRecord,
  Surface,
  Unmeasured,
  destinations,
  type Destination,
  type ReleasePath,
} from "../contracts/release.ts";
import { releaseDuration } from "../contracts/requirements.ts";
import {
  candidateDue,
  decisionRefusals,
  releasePath,
  publicationClaim,
} from "../contracts/release-rules.ts";
import { decodeManifest, encodeManifest, runProducts } from "../implementation/engine.ts";
import { forgeNotice, forgeOutput, forgeRun, forgeSummary } from "../implementation/forge.ts";
import { readSourceTree } from "../implementation/inputs.ts";
import {
  PublishFailed,
  publishSteps,
  publisher,
  type PublishStep,
} from "../implementation/publish.ts";
import { feedNotesOf, NotesHistoryJson } from "../implementation/publication.ts";
import { exportedContentProblems, exportedEntries } from "../implementation/public-export.ts";
import { exportProblems } from "../contracts/public-export.ts";
import { allRecipes } from "../implementation/registry.ts";
import {
  linuxJob,
  macJob,
  releaseProducts,
  windowsJob,
} from "../implementation/release-products.ts";
import { copyTree } from "../implementation/store-local.ts";
import { decideStored, decisionKeys } from "../implementation/release-decision.ts";
import { remoteClient, remoteStore, remoteStoreLayer } from "../implementation/store-remote.ts";
import { nextBeta } from "../implementation/version.ts";

const forgeRepository = process.env.GITHUB_REPOSITORY ?? "UsefulSoftwareCo/executor-next";

const root = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[\\/]$/u, "");

const destinationFlag = Flag.Literals("destination", ["public", "rehearsal"]).pipe(
  Flag.withDescription("Where the release goes: the public surfaces, or private rehearsal ones"),
  Flag.withDefault("rehearsal"),
);
const runFlag = Flag.String("run").pipe(Flag.withDescription("An id for this release run"));

const destinationOf = (name: string): Destination =>
  destinations[Schema.decodeUnknownSync(DestinationName)(name)];

const client = () => remoteClient.pipe(Effect.provide(FetchHttpClient.layer));

const countedHttp = (requests: { count: number }) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(
      HttpClient.HttpClient,
      HttpClient.tapRequest(() =>
        Effect.sync(() => {
          requests.count += 1;
        }),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer));

const NpmVersions = Schema.Struct({ versions: Schema.Record(Schema.String, Schema.Unknown) });

const releasedVersions = (destination: Destination) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const repository = `https://github.com/${destination.releaseRepository}.git`;
    const listed = yield* processes.string(
      ChildProcess.make(
        "git",
        ["ls-remote", "--tags", "--refs", repository, `refs/tags/${destination.releaseTagPattern}`],
        {
          cwd: root,
        },
      ),
    );
    const prefix = destination.releaseTag("");
    const tags = listed
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "")
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length));
    if (destination.name === "rehearsal")
      return [
        ...tags,
        ...(destination.versionFloor === undefined ? [] : [destination.versionFloor]),
      ];
    const npm = yield* HttpClient.HttpClient.pipe(
      Effect.flatMap((http) => http.get(`${destination.npmRegistry}/executor`)),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(NpmVersions)),
    );
    return [...tags, ...Object.keys(npm.versions)];
  });

const nextVersion = (destination: Destination) =>
  Effect.gen(function* () {
    const released = yield* releasedVersions(destination);
    return yield* nextOf(released);
  });

const nextOf = (released: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const next = nextBeta(released);
    if (next === undefined)
      return yield* Effect.die(new Error("No beta has been released; choose a version"));
    return next;
  });

const candidateKey = (destination: Destination, commit: string) =>
  objectKey(`${storePrefixes.candidates}${destination.name}/${commit}.json`);
const manifestKey = (destination: Destination, commit: string, version: string) =>
  objectKey(`${storePrefixes.candidates}${destination.name}/${commit}/${version}.manifest.json`);
const runKey = (destination: Destination, run: string, name: string) =>
  objectKey(
    `${destination.name === "public" ? storePrefixes.releases : storePrefixes.rehearsals}runs/${run}/${name}.json`,
  );

const CandidateJson = Schema.fromJsonString(Candidate);

const publishedRecords = (
  store: Effect.Success<ReturnType<typeof client>>,
  destination: Destination,
) =>
  Effect.gen(function* () {
    const listed = yield* store.list(`${storePrefixes.releases}${destination.name}/`);
    const records = yield* Effect.forEach(
      listed,
      (entry) =>
        store
          .getText(objectKey(entry.key))
          .pipe(
            Effect.map((text) =>
              Option.flatMap(text, (value) =>
                Schema.decodeUnknownOption(Schema.fromJsonString(ReleaseRecord))(value),
              ),
            ),
          ),
      { concurrency: 16 },
    );
    return records
      .flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []))
      .filter((record) => record.outcome === "published")
      .toSorted((left, right) => left.triggeredAt.localeCompare(right.triggeredAt));
  });

const lockKey = (destination: Destination) =>
  objectKey(
    `${destination.name === "public" ? storePrefixes.releases : storePrefixes.rehearsals}publishing/${destination.name}.json`,
  );

const PublicationLockJson = Schema.fromJsonString(PublicationLock);

const heldPublication = (
  store: Effect.Success<ReturnType<typeof client>>,
  destination: Destination,
) =>
  store
    .getText(lockKey(destination))
    .pipe(
      Effect.map((text) =>
        Option.getOrUndefined(
          Option.flatMap(text, Schema.decodeUnknownOption(PublicationLockJson)),
        ),
      ),
    );

const iso = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());

const decideCommand = Command.make(
  "decide",
  {
    destination: destinationFlag,
    mode: Flag.Literals("mode", ["candidate", "release"]),
    version: Flag.String("version").pipe(
      Flag.withDescription("Use this version instead of the next one"),
      Flag.optional,
    ),
    workflowCommit: Flag.String("workflow-commit").pipe(
      Flag.withDescription(
        "The commit whose workflows run this decision; refused unless its .github tree is the built commit's",
      ),
      Flag.optional,
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const destination = destinationOf(options.destination);
      const requests = { count: 0 };
      const http = countedHttp(requests);
      const phase = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis;
          const before = requests.count;
          const value = yield* effect;
          const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
          const sent = requests.count - before;
          yield* Console.log(
            `decide  ${name} in ${seconds.toFixed(2)} s${sent > 0 ? `, ${sent} store requests` : ""}`,
          );
          return value;
        });
      const source = yield* phase("source tree", readSourceTree(root));
      const { released, version } = yield* phase(
        "released versions",
        Effect.gen(function* () {
          const released = yield* releasedVersions(destination);
          const version = Option.isSome(options.version)
            ? options.version.value
            : yield* nextOf(released);
          return { released, version };
        }),
      );
      const store = yield* remoteClient.pipe(Effect.provide(http));
      const workflowsAreTheCommits = yield* Option.match(options.workflowCommit, {
        onNone: () => Effect.succeed(true),
        onSome: (workflow) =>
          workflow === source.commit
            ? Effect.succeed(true)
            : phase(
                "workflow tree",
                Effect.gen(function* () {
                  const git = (args: ReadonlyArray<string>) =>
                    processes.string(
                      ChildProcess.make("git", args, { cwd: root, stdin: "ignore" }),
                    );
                  yield* git(["fetch", "--quiet", "--depth=1", "--no-tags", "origin", workflow]);
                  const ours = (yield* git(["rev-parse", `${source.commit}:.github`])).trim();
                  const theirs = (yield* git(["rev-parse", `${workflow}:.github`])).trim();
                  return ours === theirs;
                }),
              ),
      });
      const commitReleasedAs = (yield* phase("records", publishedRecords(store, destination))).find(
        (record) => record.commit === source.commit,
      )?.version;
      const held = yield* heldPublication(store, destination);
      const thisRun = yield* forgeRun;
      const refusals = decisionRefusals({
        mode: options.mode,
        version,
        released,
        commitReleasedAs,
        workflowsAreTheCommits,
        publicationHeldBy:
          held !== undefined && (Option.isNone(thisRun) || held.run !== thisRun.value.id)
            ? held.url
            : undefined,
      });
      if (refusals.length > 0) {
        yield* forgeNotice("error", "Nothing was built", refusals.join("; "));
        return yield* Effect.die(
          new Error(
            `Refused before anything was built, for ${source.commit} as ${version}:\n  ${refusals.join("\n  ")}`,
          ),
        );
      }
      const candidate = yield* store.getText(candidateKey(destination, source.commit));
      const known = Option.flatMap(candidate, (text) =>
        Schema.decodeUnknownOption(CandidateJson)(text),
      );
      const recipes = yield* allRecipes(root);
      const { scope, items } = yield* phase(
        "keys",
        decisionKeys({
          recipes,
          source,
          version,
          release: releaseProducts,
          jobs: { windows: windowsJob, mac: macJob, linux: linuxJob },
        }),
      );
      const decided = yield* phase(
        `store plan of ${items.length} products`,
        decideStored(scope, items).pipe(Effect.provide(remoteStore.pipe(Layer.provide(http)))),
      );
      const missing = decided.release;
      const path: ReleasePath | "candidate" =
        options.mode === "candidate"
          ? "candidate"
          : releasePath(missing.map((id) => ({ versioned: recipes.get(id)?.versioned === true })));
      const jobs = decided.jobs;
      yield* Console.log(
        `commit ${source.commit}, version ${version}, path ${path}${Option.isSome(known) ? ` (candidate for ${known.value.version} built ${known.value.builtAt})` : ""}`,
      );
      for (const [job, products] of Object.entries(jobs))
        yield* Console.log(
          `${job.padEnd(8)} ${products.length === 0 ? "nothing to build" : products.join(", ")}`,
        );
      yield* forgeOutput("version", version);
      yield* forgeOutput("path", path);
      yield* forgeOutput("commit", source.commit);
      yield* forgeOutput("windows", String(jobs.windows.length > 0));
      yield* forgeOutput("mac", String(jobs.mac.length > 0));
      yield* forgeOutput("linux", String(jobs.linux.length > 0));
      yield* forgeOutput("decided_at", yield* iso);
    }),
).pipe(
  Command.withDescription(
    "Decide the version and path of a release or candidate, and which builders must run",
  ),
);

const finishCommand = Command.make(
  "finish",
  {
    destination: destinationFlag,
    version: Flag.String("version"),
    work: Flag.String("work"),
    assets: Flag.String("assets").pipe(Flag.optional),
    candidate: Flag.Boolean("candidate").pipe(Flag.withDefault(false)),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const destination = destinationOf(options.destination);
      const recipes = yield* allRecipes(root);
      const started = yield* Clock.currentTimeMillis;
      const manifest = yield* runProducts({
        root,
        work: options.work,
        version: options.version,
        selected: releaseProducts,
        recipes,
        concurrency: 6,
        onlyBuildable: false,
      }).pipe(Effect.provide(remoteStoreLayer));
      if (manifest.missing.length > 0)
        return yield* Effect.die(
          new Error(
            `Missing: ${manifest.missing.map((entry) => `${entry.id} (${entry.reason})`).join("; ")}`,
          ),
        );
      const text = yield* encodeManifest(manifest);
      yield* fs.writeFileString(path.join(options.work, "manifest.json"), `${text}\n`);
      const store = yield* client();
      if (Option.isSome(options.assets)) {
        const productStore = yield* ProductStore.pipe(Effect.provide(remoteStoreLayer));
        const assetsDirectory = options.assets.value;
        yield* fs.makeDirectory(assetsDirectory, { recursive: true });
        yield* Effect.forEach(
          manifest.products.filter((record) =>
            record.files.some((file) => file.role !== "intermediate"),
          ),
          (record) =>
            Effect.gen(function* () {
              const fetched = path.join(options.work, "fetched", record.id);
              yield* productStore.fetch(record.id, record.key, fetched);
              for (const file of record.files.filter((entry) => entry.role !== "intermediate"))
                yield* copyTree(
                  path.join(fetched, file.path),
                  path.join(assetsDirectory, file.path),
                );
            }),
          { concurrency: 6 },
        );
      }
      if (options.candidate) {
        const run = yield* forgeRun;
        yield* store.putText(manifestKey(destination, manifest.commit, manifest.version), text);
        yield* store.putText(
          candidateKey(destination, manifest.commit),
          Schema.encodeSync(CandidateJson)({
            format: 1,
            destination: destination.name,
            commit: manifest.commit,
            version: manifest.version,
            manifest: manifestKey(destination, manifest.commit, manifest.version),
            builtAt: yield* iso,
            run: Option.isSome(run) ? run.value.url : "by hand",
            seconds: Math.round(((yield* Clock.currentTimeMillis) - started) / 1000),
            phases: [],
          }),
        );
        yield* Console.log(
          `candidate ${manifest.commit.slice(0, 12)} for ${manifest.version} recorded`,
        );
      }
      const built = manifest.products
        .filter((record) => record.outcome === "built")
        .map((record) => record.id);
      yield* Console.log(
        `${manifest.products.length} products, built here: ${built.length === 0 ? "none" : built.join(", ")}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Finish every release product from the store and write the final manifest",
  ),
);

const publishCommand = Command.make(
  "publish",
  {
    destination: destinationFlag,
    manifest: Flag.String("manifest"),
    assets: Flag.String("assets"),
    work: Flag.String("work"),
    interruptAfter: Flag.Literals("interrupt-after", publishSteps).pipe(Flag.optional),
    notes: Flag.String("notes").pipe(
      Flag.withDescription("The release's notes in Markdown (release-notes.ts --output)"),
    ),
    notesHistory: Flag.String("notes-history").pipe(
      Flag.withDescription(
        "The notes history for the desktop feed (release-notes.ts --json); absent for a first release",
      ),
      Flag.optional,
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const destination = destinationOf(options.destination);
      if (destination.name === "public" && process.env.EXECUTOR_PUBLIC_RELEASE_APPROVED !== "yes")
        return yield* Effect.die(
          new Error(
            "Publishing to the public surfaces needs EXECUTOR_PUBLIC_RELEASE_APPROVED=yes from the release workflow",
          ),
        );
      const manifest = yield* fs
        .readFileString(options.manifest)
        .pipe(Effect.flatMap(decodeManifest));
      const images: Record<string, string> = {};
      for (const name of yield* fs.readDirectory(options.assets)) {
        const match = /-(amd64|arm64)\.oci\.tar$/u.exec(name);
        if (match !== null)
          images[match[1] === "amd64" ? "linux-x64" : "linux-arm64"] = path.join(
            options.assets,
            name,
          );
      }
      const notes = yield* fs.readFileString(options.notes);
      const historyFile = Option.getOrUndefined(options.notesHistory);
      const history =
        historyFile !== undefined && (yield* fs.exists(historyFile))
          ? yield* fs
              .readFileString(historyFile)
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(NotesHistoryJson)))
          : undefined;
      const feedNotes = history === undefined ? undefined : feedNotesOf(history, manifest.version);
      if (feedNotes !== undefined && feedNotes.value === undefined)
        return yield* Effect.die(new Error(feedNotes.problems.join("; ")));
      const store = yield* client();
      const run = yield* forgeRun;
      const runId = Option.isSome(run) ? run.value.id : "by hand";
      const lock = {
        format: 1,
        run: runId,
        url: Option.isSome(run) ? run.value.url : "a publication by hand",
        commit: manifest.commit,
        version: manifest.version,
        startedAt: yield* iso,
      } as const;
      const claim = Effect.gen(function* () {
        const held = yield* heldPublication(store, destination);
        const outcome = publicationClaim(held, runId);
        if (outcome === "refuse")
          return yield* new PublishFailed({
            step: "claim",
            reason: `${held?.url} holds the publication of ${held?.version}; nothing else publishes until it finishes or is unlocked`,
          });
        if (outcome === "take")
          yield* store.putText(lockKey(destination), Schema.encodeSync(PublicationLockJson)(lock));
      }).pipe(
        Effect.catchTag("StoreFailed", (error) =>
          Effect.fail(new PublishFailed({ step: "claim", reason: error.message })),
        ),
      );
      yield* publisher({
        claim,
        root,
        destination,
        manifest,
        assets: options.assets,
        images,
        commit: manifest.commit,
        work: options.work,
        interruptAfter: Option.getOrUndefined(options.interruptAfter) as PublishStep | undefined,
        releaseNotes:
          destination.name === "rehearsal"
            ? `A rehearsal of the release pipeline; private and disposable.\n\n${notes}`
            : notes,
        feedNotes: feedNotes?.value,
      });
      if (publicationClaim(yield* heldPublication(store, destination), runId) === "hold")
        yield* store.remove(lockKey(destination));
      yield* Console.log(`published ${manifest.version} to the ${destination.name} destination`);
    }),
).pipe(
  Command.withDescription("Publish a finished manifest in an order that never leaves users broken"),
);

const JobReport = Schema.Struct({
  job: Schema.String,
  phases: Schema.Array(Phase),
  surfaces: Schema.Array(Surface),
  unmeasured: Schema.optional(Schema.Array(Unmeasured)),
  retries: Schema.Array(Schema.String),
  notarization: ReleaseRecord.fields.notarization,
  built: Schema.Array(Schema.String),
});
const JobReportJson = Schema.fromJsonString(JobReport);

const PublishReport = Schema.Struct({
  phases: Schema.Array(Phase),
  surfaces: Schema.Array(Surface),
  retries: Schema.Array(Schema.String),
  unmeasured: Schema.optional(Schema.Array(Unmeasured)),
});
const PublishReportJson = Schema.fromJsonString(PublishReport);

const jobReportCommand = Command.make(
  "job-report",
  {
    destination: destinationFlag,
    run: runFlag,
    job: Flag.String("job"),
    manifest: Flag.String("manifest").pipe(Flag.optional),
    publishReport: Flag.String("publish-report").pipe(Flag.optional),
    retries: Flag.String("retries").pipe(Flag.optional),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const destination = destinationOf(options.destination);
      const readIf = (file: Option.Option<string>) =>
        Option.isNone(file)
          ? Effect.succeed(undefined)
          : fs
              .exists(file.value)
              .pipe(
                Effect.flatMap((exists) =>
                  exists ? fs.readFileString(file.value) : Effect.succeed(undefined),
                ),
              );
      const manifestText = yield* readIf(options.manifest);
      const manifest = manifestText === undefined ? undefined : yield* decodeManifest(manifestText);
      const publishText = yield* readIf(options.publishReport);
      const published =
        publishText === undefined
          ? { phases: [], surfaces: [], retries: [], unmeasured: undefined }
          : yield* Schema.decodeUnknownEffect(PublishReportJson)(publishText);
      const retriesText = yield* readIf(options.retries);
      const notarization = (manifest?.products ?? [])
        .filter((record) => record.outcome === "built")
        .flatMap((record) =>
          ["install", "app", "dmg"].flatMap((label) => {
            const prefix = label === "install" ? "notary" : `${label} notary`;
            const seconds = record.details?.[`${prefix} seconds`];
            return seconds === undefined
              ? []
              : [
                  {
                    product: record.id,
                    label,
                    seconds: Number(seconds),
                    resumed: record.details?.[`${prefix} resumed an earlier submission`] === "true",
                  },
                ];
          }),
        );
      const report = {
        job: options.job,
        phases: [
          ...published.phases,
          ...(manifest?.products ?? [])
            .filter((record) => record.outcome === "built")
            .map((record) => ({
              name: `build ${record.id}`,
              startedAt: record.startedAt ?? "",
              seconds: record.seconds,
              job: options.job,
            })),
        ],
        surfaces: published.surfaces,
        ...(published.unmeasured === undefined ? {} : { unmeasured: published.unmeasured }),
        retries: [
          ...published.retries,
          ...(retriesText ?? "").split("\n").filter((line) => line.startsWith("retry ")),
        ],
        notarization,
        built: (manifest?.products ?? [])
          .filter((record) => record.outcome === "built")
          .map((record) => record.id),
      };
      const store = yield* client();
      yield* store.putText(
        runKey(destination, options.run, `job-${options.job}`),
        Schema.encodeSync(JobReportJson)(report),
      );
      yield* Console.log(
        `job ${options.job}: ${report.built.length} built, ${report.notarization.length} notarizations, ${report.retries.length} retries`,
      );
    }),
).pipe(Command.withDescription("Store what one job of a release run did"));

const GithubJob = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  started_at: Schema.NullOr(Schema.String),
  completed_at: Schema.NullOr(Schema.String),
  created_at: Schema.optional(Schema.String),
});
const GithubJobs = Schema.Struct({ jobs: Schema.Array(GithubJob) });
const GithubRun = Schema.Struct({
  created_at: Schema.String,
  run_started_at: Schema.String,
  event: Schema.String,
});

const minutesBetween = (from: string, to: string) =>
  Math.round(((Date.parse(to) - Date.parse(from)) / 60000) * 100) / 100;

const recordCommand = Command.make(
  "record",
  {
    destination: destinationFlag,
    run: runFlag,
    path: Flag.Literals("path", ["promotion", "inline", "restamped"]),
    version: Flag.String("version"),
    commit: Flag.String("commit"),
    rehearsalCase: Flag.String("case").pipe(Flag.optional),
    triggeredAt: Flag.String("triggered-at").pipe(Flag.optional),
    outcome: Flag.Literals("outcome", ["published", "failed", "interrupted"]),
    recordFile: Flag.String("record-file").pipe(
      Flag.withDescription("Also write the record to this file, for the scoreboard to file"),
      Flag.optional,
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const destination = destinationOf(options.destination);
      const store = yield* client();
      const run = yield* forgeRun;
      const gh = (endpoint: string) =>
        processes.string(ChildProcess.make("gh", ["api", endpoint], { stdin: "ignore" }));
      const runInfo = Option.isSome(run)
        ? Schema.decodeUnknownSync(Schema.fromJsonString(GithubRun))(
            yield* gh(`repos/${forgeRepository}/actions/runs/${run.value.id}`),
          )
        : undefined;
      const jobs = Option.isSome(run)
        ? Schema.decodeUnknownSync(Schema.fromJsonString(GithubJobs))(
            yield* gh(
              `repos/${forgeRepository}/actions/runs/${run.value.id}/attempts/${run.value.attempt}/jobs?per_page=100`,
            ),
          ).jobs
        : [];
      const given = Option.getOrUndefined(options.triggeredAt);
      const triggeredAt =
        given === undefined
          ? (runInfo?.created_at ?? new Date().toISOString())
          : /^\d+$/u.test(given)
            ? new Date(Number(given) * 1000).toISOString()
            : given;
      const fs = yield* FileSystem.FileSystem;
      const appsVersion = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
      )(yield* fs.readFileString(`${root}/packages/apps/package.json`)).version;
      const appsText = yield* store.getText(
        objectKey(`${destination.appsRecords}${appsVersion}.json`),
      );
      const appsKnown = Option.flatMap(appsText, (text) =>
        Schema.decodeUnknownOption(AppsRecordJson)(text),
      );
      const appsPublication = Option.isNone(appsKnown)
        ? undefined
        : {
            version: appsKnown.value.version,
            mergedAt: appsKnown.value.mergedAt,
            ...(appsKnown.value.servedAt === undefined
              ? {}
              : { servedAt: appsKnown.value.servedAt }),
            ...(appsKnown.value.minutes === undefined
              ? {}
              : { minutesFromMerge: appsKnown.value.minutes }),
          };
      const reports = yield* store.list(
        runKey(destination, options.run, "x").replace(/x\.json$/u, ""),
      );
      const parsed = yield* Effect.forEach(reports, (entry) =>
        store
          .getText(objectKey(entry.key))
          .pipe(
            Effect.map((text) =>
              Option.isSome(text)
                ? Schema.decodeUnknownOption(JobReportJson)(text.value)
                : Option.none(),
            ),
          ),
      );
      const jobReports = parsed.flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []));
      const jobPhases: Array<Phase> = jobs
        .filter(
          (job) =>
            job.started_at !== null && job.completed_at !== null && job.conclusion !== "skipped",
        )
        .map((job) => ({
          name: `job ${job.name}`,
          startedAt: job.started_at ?? "",
          seconds: Math.round(
            (Date.parse(job.completed_at ?? "") - Date.parse(job.started_at ?? "")) / 1000,
          ),
          detail: `queued ${Math.round((Date.parse(job.started_at ?? "") - Date.parse(job.created_at ?? job.started_at ?? "")) / 1000)} s, ${job.conclusion}`,
        }));
      const surfaces = jobReports
        .flatMap((report) => report.surfaces)
        .map((entry) => ({
          ...entry,
          minutesAfterTrigger: minutesBetween(triggeredAt, entry.servingAt),
        }))
        .toSorted((left, right) => left.servingAt.localeCompare(right.servingAt));
      const last = surfaces.at(-1);
      const unmeasured = jobReports.flatMap((report) => report.unmeasured ?? []);
      const record = {
        format: 1 as const,
        requirement: "release-duration" as const,
        destination: destination.name,
        commit: options.commit,
        version: options.version,
        path: options.path,
        ...(Option.isSome(options.rehearsalCase)
          ? { rehearsalCase: options.rehearsalCase.value }
          : {}),
        triggeredAt,
        ...(last === undefined
          ? {}
          : { lastSurfaceAt: last.servingAt, minutes: last.minutesAfterTrigger }),
        outcome: options.outcome,
        phases: [...jobPhases, ...jobReports.flatMap((report) => report.phases)],
        surfaces,
        ...(unmeasured.length === 0 ? {} : { unmeasured }),
        retries: jobReports.flatMap((report) => report.retries),
        notarization: jobReports.flatMap((report) => report.notarization),
        run: Option.isSome(run) ? `${run.value.url}/attempts/${run.value.attempt}` : "by hand",
        ...(appsPublication === undefined ? {} : { apps: appsPublication }),
      };
      const encoded = Schema.encodeSync(Schema.fromJsonString(ReleaseRecord))(record);
      if (Option.isSome(options.recordFile))
        yield* fs.writeFileString(options.recordFile.value, `${encoded}\n`);
      const key = objectKey(
        `${storePrefixes.releases}${destination.name}/${options.version}/${options.run}-${Option.isSome(run) ? run.value.attempt : "1"}.json`,
      );
      yield* store.putText(key, encoded);
      const lines = [
        `### Release ${options.version} (${destination.name}, ${options.path}${Option.isSome(options.rehearsalCase) ? `, case ${options.rehearsalCase.value}` : ""})`,
        "",
        `Triggered ${triggeredAt}; ${last === undefined ? "no surface served yet" : `last surface served ${last.servingAt}: **${last.minutesAfterTrigger} min** (requirement: under ${releaseDuration.maxMinutes})`}${unmeasured.length === 0 ? "" : `, a partial figure: ${unmeasured.map((entry) => `${entry.surface} not measured (${entry.why})`).join("; ")}`}.`,
        "",
        "| Phase | Start | Seconds | Detail |",
        "|---|---|---|---|",
        ...record.phases.map(
          (phase) =>
            `| ${phase.name} | ${phase.startedAt.slice(11, 19)} | ${phase.seconds} | ${phase.detail ?? ""} |`,
        ),
        "",
        "| Surface | Serving at | Minutes after trigger |",
        "|---|---|---|",
        ...surfaces.map(
          (entry) =>
            `| ${entry.name} | ${entry.servingAt.slice(11, 19)} | ${entry.minutesAfterTrigger} |`,
        ),
        "",
        `Notarization: ${record.notarization.map((entry) => `${entry.product} ${entry.label} ${entry.seconds}s${entry.resumed ? " (resumed)" : ""}`).join("; ") || "none on this run"}.`,
        `Retries: ${record.retries.length === 0 ? "none" : record.retries.join("; ")}.`,
        `Record: ${key}`,
      ];
      yield* forgeSummary(lines.join("\n"));
      yield* Console.log(lines.join("\n"));
    }),
).pipe(
  Command.withDescription(
    "Write the release record: phases, surfaces and the time from trigger to the last surface",
  ),
);

const recordsCommand = Command.make("records", { destination: destinationFlag }, (options) =>
  Effect.gen(function* () {
    const destination = destinationOf(options.destination);
    const store = yield* client();
    const listed = yield* store.list(`${storePrefixes.releases}${destination.name}/`);
    const records = yield* Effect.forEach(listed, (entry) =>
      store
        .getText(objectKey(entry.key))
        .pipe(
          Effect.map((text) =>
            Option.isSome(text)
              ? Schema.decodeUnknownOption(Schema.fromJsonString(ReleaseRecord))(text.value)
              : Option.none(),
          ),
        ),
    );
    const decoded = records.flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []));
    for (const record of decoded.toSorted((a, b) => a.triggeredAt.localeCompare(b.triggeredAt)))
      yield* Console.log(
        [
          record.triggeredAt,
          record.version,
          record.path,
          record.rehearsalCase ?? "",
          record.outcome,
          record.minutes ?? "",
          record.run,
        ].join("\t"),
      );
    yield* Console.log(JSON.stringify(decoded));
  }),
).pipe(Command.withDescription("Print every release record, for a scoreboard"));

const AppsPackument = Schema.Struct({
  time: Schema.Record(Schema.String, Schema.String),
  versions: Schema.Record(Schema.String, Schema.Unknown),
});
const AppsRecord = Schema.Struct({
  format: Schema.Literal(1),
  version: Schema.String,
  commit: Schema.String,
  mergedAt: Schema.String,
  servedAt: Schema.optional(Schema.String),
  minutes: Schema.optional(Schema.Number),
  checkedAt: Schema.String,
  outcome: Schema.Literals(["served", "waiting", "late"]),
});
const AppsRecordJson = Schema.fromJsonString(AppsRecord);
export const appsLateMinutes = 15;

const appsWatchCommand = Command.make(
  "apps-watch",
  {
    destination: Flag.Literals("destination", ["public", "rehearsal"]).pipe(
      Flag.withDescription("Whose registry to watch: npm, or the private rehearsal one"),
    ),
    registry: Flag.String("registry").pipe(Flag.optional),
    issue: Flag.Boolean("issue").pipe(Flag.withDefault(false)),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const git = (args: ReadonlyArray<string>) =>
        processes.string(ChildProcess.make("git", args, { cwd: root, stdin: "ignore" }));
      const manifest = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
      )(yield* fs.readFileString(`${root}/packages/apps/package.json`));
      const version = manifest.version;
      const [commit = "", mergedAt = ""] = (yield* git([
        "log",
        "-1",
        "--format=%H %cI",
        "-G",
        `"version": "${version.replaceAll(".", "\\.")}"`,
        "--",
        "packages/apps/package.json",
      ]))
        .trim()
        .split(" ");
      if (commit === "")
        return yield* Effect.die(
          new Error(`No commit in this checkout set apps to ${version}; fetch more history`),
        );
      const destination = destinationOf(options.destination);
      const registry = Option.getOrElse(options.registry, () => destination.npmRegistry);
      const response = yield* HttpClient.HttpClient.pipe(
        Effect.flatMap((http) => http.get(`${registry}/apps`)),
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((answer) => answer.json),
        Effect.flatMap(Schema.decodeUnknownEffect(AppsPackument)),
      );
      const now = yield* Clock.currentTimeMillis;
      const servedAt =
        response.versions[version] === undefined ? undefined : response.time[version];
      const waited = (now - Date.parse(mergedAt)) / 60000;
      const minutes =
        servedAt === undefined
          ? undefined
          : Math.round(((Date.parse(servedAt) - Date.parse(mergedAt)) / 60000) * 100) / 100;
      const outcome =
        servedAt !== undefined ? "served" : waited > appsLateMinutes ? "late" : "waiting";
      const record = {
        format: 1 as const,
        version,
        commit,
        mergedAt,
        ...(servedAt === undefined ? {} : { servedAt }),
        ...(minutes === undefined ? {} : { minutes }),
        checkedAt: new Date(now).toISOString(),
        outcome,
      } as const;
      const store = yield* client();
      yield* store.putText(
        objectKey(`${destination.appsRecords}${version}.json`),
        Schema.encodeSync(AppsRecordJson)(record),
      );
      const line =
        outcome === "served"
          ? `apps@${version} merged ${mergedAt} (${commit.slice(0, 12)}) and npm has served it since ${servedAt}: ${minutes} min after the merge.`
          : outcome === "waiting"
            ? `apps@${version} merged ${Math.round(waited)} min ago (${commit.slice(0, 12)}); npm does not serve it yet. It is late after ${appsLateMinutes} min.`
            : `apps@${version} merged ${Math.round(waited)} min ago (${commit.slice(0, 12)}) and npm still does not serve it. Cloud offers this version to new apps, and installing such an app outside Cloud fails with "no matching version" until it is published. Check the apps publish job on main.`;
      yield* Console.log(line);
      yield* forgeSummary(line);
      const titleMark = "is not on npm minutes after its merge";
      const open = options.issue
        ? (yield* processes.string(
            ChildProcess.make(
              "gh",
              [
                "issue",
                "list",
                "--search",
                `in:title "${titleMark}"`,
                "--state",
                "open",
                "--json",
                "number",
                "--jq",
                ".[].number",
              ],
              {
                stdin: "ignore",
              },
            ),
          )).trim()
        : "";
      if (outcome === "late") {
        yield* forgeNotice("error", "apps is not on npm", line);
        if (options.issue) {
          if (open === "")
            yield* processes.string(
              ChildProcess.make(
                "gh",
                ["issue", "create", "--title", `apps@${version} ${titleMark}`, "--body", line],
                { stdin: "ignore" },
              ),
            );
          else
            yield* processes.string(
              ChildProcess.make(
                "gh",
                ["issue", "comment", open.split("\n")[0] ?? "", "--body", line],
                { stdin: "ignore" },
              ),
            );
        }
        process.exitCode = 1;
      } else if (outcome === "served" && open !== "")
        for (const number of open.split("\n"))
          yield* processes.string(
            ChildProcess.make("gh", ["issue", "close", number, "--comment", line], {
              stdin: "ignore",
            }),
          );
    }),
).pipe(
  Command.withDescription(
    "Say whether the merged apps version is on npm, and how long publishing took after the merge",
  ),
);

const exportCheckCommand = Command.make(
  "export-check",
  {
    commit: Flag.String("commit").pipe(
      Flag.withDescription("The commit whose public export to check"),
      Flag.withDefault("HEAD"),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const run = {
        must: (command: string, args: ReadonlyArray<string>) =>
          processes.string(ChildProcess.make(command, args, { stdin: "ignore" })),
      };
      const { kept, excluded } = yield* exportedEntries(run, root, options.commit);
      const problems = [
        ...exportProblems(kept),
        ...(yield* exportedContentProblems(run, root, options.commit, kept)),
      ];
      if (problems.length > 0) {
        const refusal = `The public export of ${options.commit} is refused; nothing was exported. ${problems.length} problems:\n  ${problems.join("\n  ")}`;
        yield* Console.error(refusal);
        yield* forgeNotice("error", "Public export refused", refusal);
        yield* forgeSummary(refusal);
        process.exitCode = 1;
        return;
      }
      yield* Console.log(
        `The public export of ${options.commit} holds ${kept.length} files, all in the allowed set; ${excluded} stay private`,
      );
    }),
).pipe(
  Command.withDescription(
    "Refuse a public export that would carry a file outside the allowed set of public paths",
  ),
);

const PublishedReleases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    published_at: Schema.NullOr(Schema.String),
  }),
);

const WorkflowRuns = Schema.fromJsonString(
  Schema.Struct({
    total_count: Schema.Number,
    workflow_runs: Schema.Array(
      Schema.Struct({
        id: Schema.Number,
      }),
    ),
  }),
);

const RunAttempt = Schema.fromJsonString(Schema.Struct({ run_attempt: Schema.Number }));

const activeRunStatuses = ["queued", "in_progress", "waiting", "pending", "requested"] as const;

const dueCommand = Command.make(
  "due",
  {
    destination: destinationFlag,
    event: Flag.Literals("event", ["push", "schedule"]),
    asOf: Flag.String("as-of").pipe(
      Flag.withDescription(
        "Decide as if it were this time (ISO 8601), to see when a release falls due; the decision is still reported at the real time",
      ),
      Flag.optional,
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const destination = destinationOf(options.destination);
      const source = yield* readSourceTree(root);
      const store = yield* client();
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const decidedAt = yield* iso;
      const now = Option.match(options.asOf, {
        onNone: () => Date.parse(decidedAt),
        onSome: (value) => Date.parse(value),
      });
      if (Number.isNaN(now))
        return yield* Effect.die(
          new Error(`--as-of ${Option.getOrUndefined(options.asOf)} is not a time`),
        );
      const hoursSince = (iso: string | undefined) =>
        iso === undefined ? undefined : (now - Date.parse(iso)) / 3_600_000;
      const records = yield* publishedRecords(store, destination);
      const last = records.at(-1);
      const listed = Schema.decodeUnknownSync(Schema.fromJsonString(PublishedReleases))(
        yield* processes.string(
          ChildProcess.make(
            "gh",
            ["api", `repos/${destination.releaseRepository}/releases?per_page=50`],
            { stdin: "ignore" },
          ),
        ),
      );
      const newestPublished = listed
        .filter(
          (release) =>
            !release.draft &&
            release.published_at !== null &&
            release.tag_name.startsWith(destination.releaseTag("")),
        )
        .map((release) => release.published_at ?? "")
        .toSorted()
        .at(-1);
      const lastReleaseAt = [last?.lastSurfaceAt ?? last?.triggeredAt, newestPublished]
        .filter((time): time is string => time !== undefined)
        .toSorted()
        .at(-1);
      const candidates = yield* store.list(`${storePrefixes.candidates}${destination.name}/`);
      const newestCandidate = candidates
        .filter((entry) => entry.key.endsWith(".json") && !entry.key.endsWith(".manifest.json"))
        .map((entry) => entry.uploaded)
        .toSorted()
        .at(-1);
      const headIsCandidate = Option.isSome(
        yield* store.getText(candidateKey(destination, source.commit)),
      );
      const ghJson = <A>(schema: Schema.Decoder<A, never>, path: string) =>
        processes
          .string(
            ChildProcess.make("gh", ["api", `repos/${forgeRepository}/${path}`], {
              stdin: "ignore",
            }),
          )
          .pipe(Effect.map(Schema.decodeUnknownSync(schema)));
      const releaseRuns = (query: string) =>
        ghJson(WorkflowRuns, `actions/workflows/release.yml/runs?${query}`);
      const releaseRunning = (yield* Effect.forEach(activeRunStatuses, (status) =>
        releaseRuns(`status=${status}&per_page=1`),
      )).some((runs) => runs.total_count > 0);
      const held = yield* heldPublication(store, destination);
      const stranded =
        held === undefined
          ? undefined
          : {
              run: held.run,
              url: held.url,
              attempts: yield* ghJson(RunAttempt, `actions/runs/${held.run}`).pipe(
                Effect.map((run) => run.run_attempt),
              ),
            };
      const decision = candidateDue(candidateCadence, {
        event: options.event,
        hoursSinceRelease: hoursSince(lastReleaseAt),
        hoursSinceCandidate: hoursSince(newestCandidate),
        headIsCandidate,
        headIsReleased: records.some((record) => record.commit === source.commit),
        releaseRunning,
        unfinishedPublication: stranded,
      });
      yield* Console.log(
        `cadence ${candidateCadence}, ${options.event}, ${source.commit.slice(0, 12)}, last release ${lastReleaseAt ?? "none"}${Option.isSome(options.asOf) ? `, deciding as of ${options.asOf.value}` : ""}: ${decision.why}`,
      );
      yield* forgeOutput("build", String(decision.build));
      yield* forgeOutput("release", String(decision.release));
      yield* forgeOutput("commit", source.commit);
      yield* forgeOutput("decided_at", decidedAt);
      yield* forgeOutput("resume", decision.resume ?? "");
      if (decision.stalled) return yield* Effect.die(new Error(decision.why));
    }),
).pipe(
  Command.withDescription(
    "Say whether this event should build a candidate and whether a release follows it",
  ),
);

const unlockCommand = Command.make(
  "unlock",
  {
    destination: destinationFlag,
    run: Flag.String("run").pipe(
      Flag.withDescription("The run id that holds the publication, as `release due` names it"),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const destination = destinationOf(options.destination);
      const store = yield* client();
      const held = yield* heldPublication(store, destination);
      if (held === undefined) return yield* Console.log("no publication holds the lock");
      if (publicationClaim(held, options.run) !== "hold")
        return yield* Effect.die(
          new Error(`${held.url} holds the lock for ${held.version}, not run ${options.run}`),
        );
      yield* store.remove(lockKey(destination));
      yield* Console.log(
        `unlocked ${held.version} (commit ${held.commit.slice(0, 12)}) held by ${held.url}; reconcile what it made public first (RELEASING.md)`,
      );
    }),
).pipe(
  Command.withDescription(
    "Release the publication lock a stranded run holds, after reconciling what it made public by hand",
  ),
);

const Environments = Schema.Struct({
  environments: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      deployment_branch_policy: Schema.NullOr(
        Schema.Struct({ custom_branch_policies: Schema.Boolean }),
      ),
    }),
  ),
});
const BranchPolicies = Schema.Struct({
  branch_policies: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.optional(Schema.String) }),
  ),
});

const splitCheckCommand = Command.make(
  "split-check",
  {
    repository: Flag.String("repository").pipe(Flag.withDefault(forgeRepository)),
  },
  (options) =>
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const gh = (endpoint: string) =>
        processes.string(ChildProcess.make("gh", ["api", endpoint], { stdin: "ignore" }));
      const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Environments))(
        yield* gh(`repos/${options.repository}/environments`),
      ).environments;
      const problems: Array<string> = [];
      if (listed.some((environment) => environment.name === retiredReleaseEnvironment))
        problems.push(
          `the environment ${retiredReleaseEnvironment} still exists; it holds signing and publishing secrets together`,
        );
      for (const wanted of Object.values(releaseEnvironments)) {
        const found = listed.find((environment) => environment.name === wanted.name);
        if (found === undefined) {
          problems.push(`the environment ${wanted.name} does not exist`);
          continue;
        }
        if (found.deployment_branch_policy?.custom_branch_policies !== true) {
          problems.push(
            `the environment ${wanted.name} does not limit the branches it deploys from`,
          );
          continue;
        }
        const policies = Schema.decodeUnknownSync(Schema.fromJsonString(BranchPolicies))(
          yield* gh(
            `repos/${options.repository}/environments/${wanted.name}/deployment-branch-policies`,
          ),
        ).branch_policies.map((policy) => policy.name);
        if (policies.toSorted().join(",") !== [...wanted.branches].toSorted().join(","))
          problems.push(
            `the environment ${wanted.name} deploys from ${policies.join(", ") || "no branch"}, not ${wanted.branches.join(", ")}`,
          );
      }
      if (problems.length > 0) {
        yield* Console.error(
          `The release secrets are not split; nothing that needs them may run:\n  ${problems.join("\n  ")}`,
        );
        process.exitCode = 1;
        return;
      }
      yield* Console.log(
        `The release secrets are split: ${Object.values(releaseEnvironments)
          .map((environment) => `${environment.name} (${environment.branches.join(", ")})`)
          .join(" and ")}, and ${retiredReleaseEnvironment} is gone`,
      );
    }),
).pipe(
  Command.withDescription(
    "Refuse to go on unless signing and publishing secrets live in separate environments limited to main",
  ),
);

const nextCommand = Command.make("next-version", { destination: destinationFlag }, (options) =>
  Effect.gen(function* () {
    const version = yield* nextVersion(destinationOf(options.destination));
    yield* Console.log(version);
  }),
).pipe(Command.withDescription("Print the next beta for a destination"));

const cli = Command.make("release").pipe(
  Command.withDescription("Release Executor: decide, finish, publish and record"),
  Command.withSubcommands([
    decideCommand,
    finishCommand,
    publishCommand,
    jobReportCommand,
    recordCommand,
    recordsCommand,
    nextCommand,
    appsWatchCommand,
    exportCheckCommand,
    dueCommand,
    unlockCommand,
    splitCheckCommand,
  ]),
);

NodeRuntime.runMain(
  Command.run(cli, { version: "1" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  ),
);
