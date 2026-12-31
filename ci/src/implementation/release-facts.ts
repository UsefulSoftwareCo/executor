import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { objectKey, storePrefixes } from "../contracts/product-store.ts";
import { ReleaseRecord, type Destination } from "../contracts/release.ts";
import {
  checksNotPassed,
  newestOf,
  otherVersionsOfRun,
  unrecordedAfter,
  type StableFacts,
} from "../contracts/release-rules.ts";
import { runIdOf } from "../contracts/verdict.ts";
import type { ForgeRun } from "./forge.ts";
import type { RemoteClient } from "./store-remote.ts";

const NpmVersions = Schema.Struct({ versions: Schema.Record(Schema.String, Schema.Unknown) });

export const releasedVersions = (destination: Destination, root: string) =>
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

export const publishedRecords = (
  store: Pick<RemoteClient, "list" | "getText">,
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

const GithubComparison = Schema.fromJsonString(Schema.Struct({ status: Schema.String }));

const RunJobs = Schema.fromJsonString(
  Schema.Struct({
    jobs: Schema.Array(
      Schema.Struct({ name: Schema.String, conclusion: Schema.NullOr(Schema.String) }),
    ),
  }),
);

export const stableFacts = (request: {
  readonly repository: string;
  readonly commit: string;
  readonly fromBeta: string | undefined;
  readonly released: ReadonlyArray<string>;
  readonly records: ReadonlyArray<ReleaseRecord>;
  readonly run: Option.Option<ForgeRun>;
}) =>
  Effect.gen(function* () {
    const { repository, commit, fromBeta, released, records, run } = request;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const gh = (endpoint: string) =>
      processes.string(
        ChildProcess.make("gh", ["api", `repos/${repository}/${endpoint}`], {
          stdin: "ignore",
        }),
      );
    const holds = (other: string | undefined) =>
      other === undefined
        ? Effect.succeed(false)
        : other === commit
          ? Effect.succeed(true)
          : gh(`compare/${other}...${commit}?per_page=1`).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(GithubComparison)),
              Effect.map(({ status }) => status === "ahead" || status === "identical"),
            );
    const recordOf = (version: string | undefined) =>
      records.filter((record) => record.version === version).at(-1);
    const newestBeta = newestOf("beta", released);
    const newestStable = newestOf("latest", released);
    const beta =
      fromBeta !== undefined && released.includes(fromBeta) ? recordOf(fromBeta) : undefined;
    const betaRun = beta === undefined ? undefined : runIdOf(beta.run);
    const betaJobs =
      betaRun === undefined
        ? []
        : (yield* gh(`actions/runs/${betaRun}/jobs?filter=latest&per_page=100`).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(RunJobs)),
          )).jobs;
    return {
      switchedOn: process.env.EXECUTOR_STABLE_RELEASES === "true",
      start: Option.isSome(run)
        ? { event: run.value.event, attempt: run.value.attempt, actor: run.value.actor }
        : undefined,
      commit,
      betaCommit: beta?.commit,
      betaChecksNotPassed: [
        ...checksNotPassed(betaJobs, otherVersionsOfRun(records, beta)),
        ...unrecordedAfter(beta?.version, released, records).map(
          (version) =>
            `${version} is public without a record, so its run may be the same one and these checks its own`,
        ),
      ],
      newestStable,
      holdsNewestStable: yield* holds(recordOf(newestStable)?.commit),
      newestBeta,
      holdsNewestBeta: yield* holds(recordOf(newestBeta)?.commit),
    } satisfies StableFacts;
  });
