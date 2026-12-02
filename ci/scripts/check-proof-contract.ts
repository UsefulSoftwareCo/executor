import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { journeys } from "../../journeys/src/journeys/index.ts";
import { journeyFileOf } from "../src/contracts/gate-paths.ts";
import type { GatePlan } from "../src/contracts/gate.ts";
import { EvidencePlanJson } from "../src/contracts/proof-evidence.ts";
import {
  EvidenceItem,
  countsOf,
  proofContract,
  requiredRoles,
  type ProofManifest,
} from "../src/contracts/proof-manifest.ts";
import { assembleJourneyEvidence } from "../src/implementation/gate/journey-evidence.ts";
import { outputWarnShare } from "../src/contracts/output-limits.ts";
import { worstCaseOutputs } from "../src/implementation/output-sizes.ts";
import {
  notStoredLocation,
  proofCommentBounds,
  renderProofComment,
} from "../src/implementation/proof-comment.ts";

const forgeCommentLimit = 65_536;

const recordedFile = fileURLToPath(
  new URL("../src/contracts/proof-contract.json", import.meta.url),
);
const problems: Array<string> = [];

const commit = "0".repeat(40);
const plan = {
  commits: { head: commit, base: commit, tested: commit },
  journeys: {
    considered: journeys.length,
    sharedReasons: ["every declared journey, to check the proof can carry its evidence"],
    planned: journeys.map((journey) => ({
      id: journey.id,
      feature: journey.feature,
      surface: journey.surface,
      file: journeyFileOf(journey.id),
      because: [],
      expectedChanged: [],
      newRecordings: [],
      harnessChanged: false,
    })),
    notAffected: [],
  },
  proofCode: { touched: false, paths: [] },
} as unknown as GatePlan;

const out = mkdtempSync(join(tmpdir(), "proof-contract-"));
try {
  assembleJourneyEvidence({ plan, reports: out, out, runs: [], checks: [] });
  const evidence = Schema.decodeUnknownSync(EvidencePlanJson)(
    readFileSync(join(out, "plan.json"), "utf8"),
  );
  for (const journey of journeys)
    if (!evidence.items.some((item) => item.id.startsWith(`${journey.id}.`)))
      problems.push(
        `${journey.id} (surface ${journey.surface}) yields no evidence the proof can carry: give its surface's kind an evidence type in ci/src/contracts/proof-manifest.ts and journey-evidence.ts`,
      );
  for (const item of evidence.items) {
    const asStored = Schema.decodeUnknownOption(EvidenceItem)({
      ...item,
      status: "not-run",
      files: [],
    });
    if (asStored._tag === "None")
      problems.push(
        `${item.id} (${item.type} on ${item.surface}) does not match the proof manifest the store accepts`,
      );
    if (requiredRoles[item.type] === undefined)
      problems.push(`${item.id}: the evidence type ${item.type} names no files`);
  }
  const failing = evidence.items.map((item) => ({
    ...item,
    status: "failed" as const,
    detail: `${item.caption} did not show what it should`,
    files: [],
  }));
  const runUrl = "https://github.com/UsefulSoftwareCo/executor-next/actions/runs/1";
  const body = renderProofComment({
    manifest: {
      schema: "executor-proof/v1",
      repository: "UsefulSoftwareCo/executor-next",
      subject: { _tag: "PullRequest", number: 1 },
      commits: { head: commit, base: commit, tested: commit },
      run: {
        id: "1",
        attempt: 1,
        event: "pull_request",
        ref: "refs/pull/1/merge",
        workflowRef: "",
        url: runUrl,
      },
      builtAt: "2026-01-01T00:00:00.000Z",
      features: [],
      evidence: failing,
      contractDiff: { root: "surface", base: commit, head: commit, surfaces: [] },
      checks: [],
      timings: [],
      sizes: [],
      counts: countsOf(failing as ReadonlyArray<EvidenceItem>),
      verdict: "fail",
      plan: {
        considered: journeys.length,
        planned: journeys.map((journey) => ({
          journey: journey.id,
          because: [],
          expectedChanged: journey.checkpoints.map((checkpoint) => checkpoint.id),
        })),
        notAffected: [],
        proofCode: { touched: false, paths: [] },
      },
    } as unknown as ProofManifest,
    location: notStoredLocation(runUrl, "a check of the comment's size"),
    pullRequestHead: commit,
  });
  if (body.length > Math.min(proofCommentBounds.characters, forgeCommentLimit))
    problems.push(
      `the proof comment for every declared journey failing is ${body.length} characters, over its bound of ${proofCommentBounds.characters} (the forge refuses more than ${forgeCommentLimit}); a list in ci/src/implementation/proof-comment.ts is not capped`,
    );
  if (body.includes("The rest of this proof is in the [viewer]"))
    problems.push(
      `the proof comment for every declared journey failing (${journeys.length}) no longer fits its ${proofCommentBounds.characters} characters before its last sections, so it is cut short: cap the section that grew with the suite in ci/src/implementation/proof-comment.ts`,
    );
} catch (error) {
  problems.push(`the journeys' evidence could not be assembled: ${String(error)}`);
} finally {
  rmSync(out, { recursive: true, force: true });
}

const outputs = worstCaseOutputs(journeys);
for (const output of outputs)
  if (output.cappedBy !== undefined) {
    if (output.size > output.limit)
      problems.push(
        `${output.output} is capped at ${output.size} ${output.unit} by ${output.cappedBy}, past its limit of ${output.limit} (${output.enforcedBy}). Lower the cap.`,
      );
  } else if (output.size > output.limit * outputWarnShare)
    problems.push(
      `${output.output} would be ${output.size} ${output.unit} for the worst report the declared suite (${journeys.length} journeys) can produce, past ${Math.round(outputWarnShare * 100)}% of its limit of ${output.limit} (${output.enforcedBy}). Bound what grows with the suite before adding more, in the code that writes it; the limits are listed in ci/src/contracts/output-limits.ts.`,
    );

const current = proofContract();
const recorded = JSON.parse(readFileSync(recordedFile, "utf8")) as {
  readonly fingerprint: string;
  readonly previous?: ReadonlyArray<string>;
};
if (!Array.isArray(recorded.previous))
  problems.push(
    "ci/src/contracts/proof-contract.json must list the fingerprints this contract replaced, newest first, in previous; a run uses it to tell a store that is behind from one that is newer",
  );
else if (recorded.previous.includes(current.fingerprint))
  problems.push(
    `ci/src/contracts/proof-contract.json lists the current fingerprint ${current.fingerprint} among those it replaced`,
  );
if (recorded.fingerprint !== current.fingerprint)
  problems.push(
    `The proof contract changed (fingerprint ${recorded.fingerprint} → ${current.fingerprint}). The deployed proof store refuses manifests it does not know, so after this merges, redeploy it (bun run --cwd ci proof-store:deploy) before relying on stored proof. Then record the new fingerprint, keeping the one it replaces: write ${JSON.stringify({ version: current.version, fingerprint: current.fingerprint, previous: [recorded.fingerprint, ...(recorded.previous ?? [])] })} to ci/src/contracts/proof-contract.json.`,
  );

if (problems.length > 0) {
  process.stderr.write(`${problems.map((problem) => `proof contract: ${problem}`).join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(
  `Every declared journey's evidence (${journeys.length}) matches the proof contract ${current.version} ${current.fingerprint}, and their proof comment, every one failing, fits its bound; the worst report this suite can produce keeps every output that grows with it under ${Math.round(outputWarnShare * 100)}% of its limit (${outputs
    .filter((output) => output.cappedBy === undefined)
    .map((output) => `${output.output} ${Math.round((output.size / output.limit) * 100)}%`)
    .join(", ")}), and every capped output within its limit (${outputs
    .filter((output) => output.cappedBy !== undefined)
    .map((output) => `${output.output} ${output.size} of ${output.limit} ${output.unit}`)
    .join(", ")}).\n`,
);
