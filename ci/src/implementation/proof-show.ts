import { Console, Effect, Option, Result, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { ContractDiffJson, type ContractDiff } from "../contracts/proof-manifest.ts";
import {
  proofShowExitCodes,
  proofShowMeanings,
  readProof,
  renderProof,
  testEvidenceOf,
  type ProofReading,
} from "../contracts/proof-reading.ts";
import { proofUploadPolicy } from "../contracts/proof-store.ts";
import {
  bundleFileMatches,
  bundleOf,
  runEvents,
  usableStored,
  type RunEvent,
} from "../contracts/verdict.ts";
import { VerdictFailed, fetchBundleFile, waitForVerdict } from "./verdict.ts";

export type ShowResult =
  | {
      readonly shown: "reading";
      readonly reading: ProofReading;
      readonly gate: string;
      readonly github: { readonly requests: number; readonly counted: number };
      readonly storeReads: number;
    }
  | {
      readonly shown: "no-proof";
      readonly why: string;
      readonly gate: string;
      readonly next: string;
      readonly exitCode: number;
      readonly github: { readonly requests: number; readonly counted: number };
    };

const readDiff = (viewer: string, manifestDiff: ContractDiff) =>
  Effect.gen(function* () {
    const named = manifestDiff.file;
    if (named === undefined) return { diff: manifestDiff, complete: true, reads: 0 };
    const fetched = yield* fetchBundleFile(`${viewer}${named.path}`).pipe(
      Effect.orElseSucceed(() => ({ found: false, status: 0 }) as const),
    );
    if (!fetched.found || !bundleFileMatches(named, fetched.file))
      return { diff: manifestDiff, complete: false, reads: 1 };
    const decoded = Schema.decodeUnknownResult(ContractDiffJson)(fetched.file.text);
    return Result.isSuccess(decoded)
      ? { diff: decoded.success, complete: true, reads: 1 }
      : { diff: manifestDiff, complete: false, reads: 1 };
  });

export const showProof = (options: {
  readonly sha: string | undefined;
  readonly pull: number | undefined;
  readonly repository: string;
  readonly apiUrl: string;
  readonly waitSeconds: number;
  readonly event?: RunEvent | undefined;
}) =>
  Effect.gen(function* () {
    const waited = yield* waitForVerdict({
      sha: options.sha,
      pull: options.pull,
      repository: options.repository,
      apiUrl: options.apiUrl,
      intervalSeconds: 10,
      maxSeconds: options.waitSeconds,
      event: options.event,
    });
    const { facts, verdict, counts } = waited;
    const github = { requests: counts.requests, counted: counts.requests - counts.notModified };
    const stored = usableStored(facts);
    const viewer = bundleOf(facts.proof?.targetUrl ?? "")?.viewer;
    if (stored === undefined || stored.report === undefined || viewer === undefined) {
      const why =
        facts.report?.read === "unusable"
          ? facts.report.why
          : facts.proof === undefined || facts.proof.state === "pending"
            ? "the proof job has not posted a stored proof for this commit"
            : viewer === undefined
              ? `the proof was not stored: ${facts.proof.description}`
              : stored === undefined
                ? "the stored proof is not for this commit and run"
                : "the stored proof names no gate report";
      return {
        shown: "no-proof",
        why,
        gate: verdict.headline,
        next:
          verdict.outcome === "gave-up" || verdict.outcome === "not-started"
            ? `wait for the verdict first: bun run ci verdict --sha ${verdict.sha}${verdict.pull === undefined ? "" : ` --pr ${verdict.pull}`}`
            : "the verdict tool reads what the gate recorded: bun run ci verdict for this commit",
        exitCode: proofShowExitCodes["no-proof"],
        github,
      } satisfies ShowResult;
    }
    const diff = yield* readDiff(viewer, stored.manifest.contractDiff);
    const reading = readProof({
      manifest: stored.manifest,
      report: stored.report,
      diff: diff.diff,
      diffComplete: diff.complete,
      viewer,
      tests: testEvidenceOf(stored.report),
    });
    return {
      shown: "reading",
      reading,
      gate: verdict.headline,
      github,
      storeReads: counts.storeReads + diff.reads,
    } satisfies ShowResult;
  });

const exitLines = Object.entries(proofShowExitCodes).map(
  ([outcome, code]) =>
    `  ${code}  ${outcome.padEnd(9)} ${proofShowMeanings[outcome as keyof typeof proofShowMeanings]}`,
);

export const showCommand = Command.make(
  "show",
  {
    sha: Flag.String("sha").pipe(
      Flag.withDescription("The commit whose proof to read (full or short)."),
      Flag.optional,
    ),
    pr: Flag.Int("pr").pipe(
      Flag.withDescription("The pull request; alone, its head."),
      Flag.optional,
    ),
    wait: Flag.Int("wait").pipe(
      Flag.withDescription(
        "Seconds to wait for the gate's verdict first (default 0: read what is there now).",
      ),
      Flag.withDefault(0),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the same content as JSON."),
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
      const result = yield* showProof({
        sha,
        pull,
        repository: flags.repository,
        apiUrl: flags.apiUrl.replace(/\/$/u, ""),
        waitSeconds: Math.max(0, flags.wait),
        event: Option.getOrUndefined(flags.event),
      });
      if (flags.json) yield* Console.log(JSON.stringify(result, null, 2));
      else if (result.shown === "no-proof")
        yield* Console.log(
          [
            `NO PROOF to show: ${result.why}`,
            `  gate: ${result.gate}`,
            `next: ${result.next}`,
            `github: ${result.github.requests} requests, ${result.github.counted} counted`,
          ].join("\n"),
        );
      else
        yield* Console.log(
          `${renderProof(result.reading, result.gate)}\ngithub: ${result.github.requests} requests, ${result.github.counted} counted; proof store: ${result.storeReads} reads`,
        );
      process.exitCode = result.shown === "no-proof" ? result.exitCode : result.reading.exitCode;
    }).pipe(
      Effect.catchIf(Schema.is(VerdictFailed), (error) =>
        Console.error(`proof show: ${error.message}`).pipe(
          Effect.andThen(
            Effect.sync(() => {
              process.exitCode = proofShowExitCodes.error;
            }),
          ),
        ),
      ),
    ),
).pipe(
  Command.withShortDescription(
    "Read a commit's stored proof: what it claims, what proves each claim, and what is unproven.",
  ),
  Command.withDescription(
    [
      "Read the stored proof of one commit: what the change claims, what in this run proves each claim, what else ran and moved, the contract diff, what was left out, and the page.",
      "It finds the proof exactly as bun run ci verdict does, for that commit and its gate run only.",
      "",
      "Exit codes, stable:",
      ...exitLines,
      "",
      "Examples:",
      "  bun run ci proof show --pr <N>",
      "  bun run ci proof show --sha $(git rev-parse HEAD) --json",
    ].join("\n"),
  ),
);
