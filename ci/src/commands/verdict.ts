import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { CliError, Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { proofUploadPolicy } from "../contracts/proof-store.ts";
import {
  renderVerdict,
  verdictExitCodes,
  verdictMeanings,
  runEvents,
  verdictWaiting,
} from "../contracts/verdict.ts";
import { VerdictFailed, waitForVerdict, type WaitResult } from "../implementation/verdict.ts";

const exitCodeLines = Object.entries(verdictExitCodes).map(
  ([outcome, code]) =>
    `  ${code}  ${outcome.padEnd(17)} ${verdictMeanings[outcome as keyof typeof verdictMeanings]}`,
);

const description = [
  "Wait for the gate's verdict on one commit, print it, and exit with its code.",
  "",
  "It blocks until the gate job (the required check, named gate) has finished for exactly that commit,",
  "reads the stored report the proof status points at, and prints the verdict, the push-to-verdict",
  "time, and for a failure each cause with its first error line, its evidence and its reproduce",
  "command. A newer push to the pull request ends the wait as superseded; a verdict is never read",
  "for any commit but the one asked about. It asks GitHub every --interval seconds with conditional",
  "requests, which cost nothing while nothing changes, and says on exit how many requests it made.",
  "It uses GH_TOKEN, GITHUB_TOKEN or gh auth token, and never prints a token.",
  "",
  "Exit codes, stable:",
  ...exitCodeLines,
  "",
  "Examples:",
  "  bun run ci verdict --pr <N>",
  "  bun run ci verdict --sha $(git rev-parse HEAD)",
  "  bun run ci verdict --sha <sha> --json",
  "  bun run ci verdict --sha <sha> --event push   (the branch's own run, as on main)",
].join("\n");

const printText = (result: WaitResult) =>
  Console.log(
    [
      renderVerdict(result.verdict),
      `github: ${result.counts.requests} requests in ${result.waitedSeconds} s, ${result.counts.requests - result.counts.notModified} counted against the shared limit (${result.counts.notModified} unchanged answers, which GitHub does not count; ${result.remaining} left); proof store: ${result.counts.storeReads} read${result.counts.storeReads === 1 ? "" : "s"}`,
    ].join("\n"),
  );

const printJson = (result: WaitResult) =>
  Console.log(
    JSON.stringify(
      {
        ...result.verdict,
        github: {
          requests: result.counts.requests,
          counted: result.counts.requests - result.counts.notModified,
          notModified: result.counts.notModified,
          remaining: result.remaining,
        },
        proofStoreReads: result.counts.storeReads,
        waitedSeconds: result.waitedSeconds,
      },
      null,
      2,
    ),
  );

const verdict = Command.make(
  "verdict",
  {
    sha: Flag.String("sha").pipe(
      Flag.withDescription("The commit to wait for (full or short)."),
      Flag.optional,
    ),
    pr: Flag.Int("pr").pipe(
      Flag.withDescription(
        "The pull request. Alone, it waits for the pull request's head when the tool starts.",
      ),
      Flag.optional,
    ),
    max: Flag.Int("max").pipe(
      Flag.withDescription(
        `Seconds to wait before giving up and printing the command to resume (default ${verdictWaiting.maxSeconds}, which fits a 10-minute tool call).`,
      ),
      Flag.withDefault(verdictWaiting.maxSeconds),
    ),
    interval: Flag.Int("interval").pipe(
      Flag.withDescription(
        `Seconds between two looks at GitHub (default ${verdictWaiting.intervalSeconds}, at least 5).`,
      ),
      Flag.withDefault(verdictWaiting.intervalSeconds),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the same content as JSON, for tools."),
      Flag.withDefault(false),
    ),
    event: Flag.Literals("event", runEvents).pipe(
      Flag.withDescription(
        "Which run of the gate to read: pull_request (the default when the commit is a pull request's head) or push (the run a push to the branch started, as on main).",
      ),
      Flag.optional,
    ),
    repository: Flag.String("repo").pipe(
      Flag.withDescription("owner/name of the repository."),
      Flag.withDefault(proofUploadPolicy.repository),
    ),
    apiUrl: Flag.String("api-url").pipe(
      Flag.withDescription("The GitHub API's address."),
      Flag.withDefault("https://api.github.com"),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const sha = Option.getOrUndefined(flags.sha);
      const pull = Option.getOrUndefined(flags.pr);
      if (sha === undefined && pull === undefined)
        return yield* new VerdictFailed({ message: "give --sha SHA, --pr N, or both" });
      if (flags.interval < 5 || flags.max < flags.interval)
        return yield* new VerdictFailed({
          message: "--interval must be at least 5 seconds and --max at least --interval",
        });
      const result = yield* waitForVerdict({
        sha,
        pull,
        repository: flags.repository,
        apiUrl: flags.apiUrl.replace(/\/$/u, ""),
        intervalSeconds: flags.interval,
        maxSeconds: flags.max,
        event: Option.getOrUndefined(flags.event),
      });
      yield* flags.json ? printJson(result) : printText(result);
      process.exitCode = result.verdict.exitCode;
    }),
).pipe(Command.withDescription(description));

NodeRuntime.runMain(
  Command.run(verdict, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    Effect.catch((error) =>
      Console.error(
        CliError.isCliError(error)
          ? String(error)
          : `verdict: ${Schema.is(VerdictFailed)(error) ? error.message : String(error)}`,
      ).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = verdictExitCodes.error;
          }),
        ),
      ),
    ),
  ),
);
