import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema, Sink, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import { destinations } from "../src/contracts/release.ts";
import {
  decisionRefusals,
  failedChecks,
  verifiedPlatforms,
} from "../src/contracts/release-rules.ts";
import { patience } from "../src/implementation/patient.ts";
import {
  publishedRecords,
  releasedVersions,
  stableFacts,
} from "../src/implementation/release-facts.ts";
import { publishedRecord, repository, type PublishedBeta } from "../testing/release-record.ts";
import declarations from "./release-facts.verifies.ts";

const destination = destinations.public;
const stable = { version: "2.0.1", commit: "d".repeat(40), attempt: 1 };
const older = { commit: "a".repeat(40), attempt: 1 };
const newer = { commit: "b".repeat(40), attempt: 2 };
const lines = {
  first: { version: "2.0.1", before: [], line: "2.0.0" },
  fix: { version: "2.0.2", before: [stable], line: "2.1.0" },
} as const;

const storeWith = (betas: ReadonlyArray<PublishedBeta>) => ({
  list: (prefix: string) =>
    Effect.succeed(
      betas.map((beta) => ({
        key: `${prefix}${beta.version}/7-${beta.attempt}.json`,
        size: 1,
        uploaded: "2027-01-01T00:00:00Z",
      })),
    ),
  getText: (key: string) =>
    Effect.succeed(
      Option.map(
        Option.fromNullishOr(betas.find((beta) => key.includes(`/${beta.version}/`))),
        (beta) => JSON.stringify(publishedRecord(beta)),
      ),
    ),
});

const jobs = [
  ...verifiedPlatforms.map((platform) => `verify / verify (${platform}, a-runner, *.tgz)`),
  "verify / proof",
].map((name) => ({ name, conclusion: "success" }));

const answerTo = (line: string, tagged: ReadonlyArray<PublishedBeta>) => {
  if (line.startsWith("git ls-remote"))
    return tagged
      .map((beta) => `${"c".repeat(40)}\trefs/tags/${destination.releaseTag(beta.version)}`)
      .join("\n");
  if (line.includes("/actions/runs/7/jobs")) return JSON.stringify({ jobs });
  if (line.includes(`compare/${newer.commit}...${older.commit}`))
    return JSON.stringify({ status: "behind" });
  if (
    line.includes(`compare/${older.commit}...${newer.commit}`) ||
    line.includes(`compare/${stable.commit}...`)
  )
    return JSON.stringify({ status: "ahead" });
  throw new Error(`nothing answers: ${line}`);
};

const commandsWith = (tagged: ReadonlyArray<PublishedBeta>) =>
  ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const line = command._tag === "StandardCommand" ? [command.command, ...command.args] : [];
      const output = Stream.make(new TextEncoder().encode(answerTo(line.join(" "), tagged)));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: output,
        stderr: Stream.empty,
        all: output,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );

const npmWith = (betas: ReadonlyArray<PublishedBeta>) =>
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(
          JSON.stringify({
            versions: Object.fromEntries(
              ["1.6.14", "2.0.0", ...betas.map((beta) => beta.version)].map((name) => [name, {}]),
            ),
          }),
        ),
      ),
    ),
  );

tests(declarations, {
  "failed-check-fails-its-job": property(
    { results: Schema.Array(Schema.Boolean).check(Schema.isMaxLength(6)) },
    ({ results }) =>
      Effect.sync(() => {
        const passed = results.length > 0 && !results.includes(false);
        expect(failedChecks("darwin", results) === undefined).toBe(passed);
      }),
  ),
  "newest-beta-known-without-its-record": property(
    {
      release: Schema.Literals(["first", "fix"]),
      newerIsPublic: Schema.Boolean,
      newerIsRecorded: Schema.Boolean,
      namedBy: Schema.Literals(["tags", "npm", "both"]),
      from: Schema.Literals(["older", "newer"]),
    },
    ({ release, newerIsPublic, newerIsRecorded, namedBy, from }) => {
      const { version, before, line } = lines[release];
      const first = { ...older, version: `${line}-beta.1` };
      const second = { ...newer, version: `${line}-beta.2` };
      const named = from === "older" ? first : second;
      const always = [...before, first];
      const all = newerIsPublic ? [...always, second] : always;
      const isRecorded = newerIsPublic && newerIsRecorded;
      return Effect.gen(function* () {
        const released = yield* releasedVersions(destination, ".", patience(0));
        const records = yield* publishedRecords(
          storeWith(isRecorded ? [...always, second] : always),
          destination,
        );
        const facts = yield* stableFacts({
          repository,
          commit: named.commit,
          fromBeta: named.version,
          released,
          records,
          run: Option.none(),
          patience: patience(0),
        });
        const refusals = decisionRefusals({
          mode: "release",
          version,
          released,
          commitReleasedAs: undefined,
          workflowsAreTheCommits: true,
          publicationHeldBy: undefined,
          branch: "main",
          fromBeta: named.version,
          stable: {
            ...facts,
            switchedOn: true,
            start: { event: "workflow_dispatch", attempt: "1", actor: "someone" },
          },
        });
        const problems = [
          ...(from === "older" && newerIsPublic && release === "first"
            ? [`would be offered to people on ${second.version}`]
            : []),
          ...(from === "older" && newerIsPublic && !newerIsRecorded
            ? [`${second.version} is public without a record`]
            : []),
          ...(isRecorded
            ? [`its run also published ${from === "older" ? second.version : first.version}`]
            : []),
          ...(from === "newer" && !isRecorded
            ? [`no record says that ${second.version} was published`]
            : []),
        ];
        expect(refusals.length === 0).toBe(problems.length === 0);
        for (const problem of problems) expect(refusals.join("; ")).toContain(problem);
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          commandsWith(namedBy === "npm" ? always : all),
        ),
        Effect.provideService(HttpClient.HttpClient, npmWith(namedBy === "tags" ? always : all)),
      );
    },
  ),
});
