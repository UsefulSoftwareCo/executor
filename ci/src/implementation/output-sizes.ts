import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import type { Journey } from "../../../journeys/src/contracts/journey.ts";
import type { GatePlan, GateReport } from "../contracts/gate.ts";
import { journeyFileOf } from "../contracts/gate-paths.ts";
import { boundedReportOf, outputLimits, type OutputLimit } from "../contracts/output-limits.ts";
import { EvidencePlanJson } from "../contracts/proof-evidence.ts";
import {
  ProofManifestJson,
  clipText,
  countsOf,
  gatePlanFile,
  gateReportFile,
  requiredRoles,
  summarizeContractDiff,
  type ContractDiff,
  type EvidenceItem,
  type ProofManifest,
} from "../contracts/proof-manifest.ts";
import { assembleJourneyEvidence, manifestPlanOf } from "./gate/journey-evidence.ts";
import { admissionMatrixOf, journeyBatchLimit } from "./gate/plan.ts";
import {
  admissionUnitsLater,
  admissionUnitsNow,
  evidenceBudgetBytes,
} from "../contracts/gate-paths.ts";
import type { AdmissionUnit } from "../contracts/gate.ts";
import { manifestGateOf, renderMarkdown } from "./gate/report.ts";
import { notStoredLocation, proofStatus, renderProofComment } from "./proof-comment.ts";

const commit = "0".repeat(40);
const hash = "f".repeat(64);
const long = (seed: string) => `${seed} ${"x".repeat(4_000)}`;

export type OutputSize = OutputLimit & { readonly size: number; readonly cappedBy?: string };

const worstPlan = (journeys: ReadonlyArray<Journey>): GatePlan =>
  ({
    commits: { head: commit, base: commit, tested: commit },
    journeys: {
      considered: journeys.length,
      sharedReasons: Array.from({ length: 20 }, (_, index) => long(`shared reason ${index}`)),
      planned: journeys.map((journey) => ({
        id: journey.id,
        feature: journey.feature,
        surface: journey.surface,
        file: journeyFileOf(journey.id),
        because: Array.from({ length: 5 }, (_, index) => long(`${journey.id} reason ${index}`)),
        expectedChanged: journey.checkpoints.map((checkpoint) => checkpoint.id),
        newRecordings: [],
        harnessChanged: true,
      })),
      notAffected: [],
      shards: [],
    },
    proofCode: {
      touched: true,
      paths: Array.from({ length: 3_000 }, (_, index) => `ci/src/changed/file-${index}.ts`),
    },
  }) as unknown as GatePlan;

const worstReport = (journeys: ReadonlyArray<Journey>, plan: GatePlan): GateReport =>
  ({
    schema: "executor-gate-report/v1",
    commits: plan.commits,
    tree: commit,
    platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
    startedAt: "2026-01-01T00:00:00.000Z",
    totalMs: 300_000,
    steps: Array.from({ length: 300 }, (_, index) => ({
      id: `step-${index}`,
      title: long(`step ${index}`),
      group: "checks",
      outcome: "failed",
      startedAtMs: 0,
      durationMs: 1_000,
      inputs: { key: "k", fineKey: "k", fineWouldReuse: false },
      reproduce: long("bun run"),
      next: long("next"),
      log: long("log"),
    })),
    tests: {
      passed: 0,
      failed: 2_000,
      seed: 1,
      replay: long("replay"),
      files: Array.from({ length: 2_000 }, (_, index) => ({
        file: long(`file ${index}`),
        passed: 0,
        failed: 1,
        durationMs: 1,
      })),
      failures: Array.from({ length: 2_000 }, (_, index) => ({
        file: long(`file ${index}`),
        name: long(`test ${index}`),
        errors: [long("error"), long("error")],
        replay: long("replay"),
      })),
      breaches: Array.from({ length: 200 }, (_, index) => long(`breach ${index}`)),
    },
    admissions: journeys.map((journey) => ({
      kind: "journeys",
      file: journeyFileOf(journey.id),
      journey: journey.id,
      key: hash,
      state: "pending",
      units: 6,
      done: 0,
      ranHere: 0,
      runningLater: 6,
      failedRuns: 0,
      reproduce: long("bun run ci gate admission"),
      detail: long("detail"),
    })),
    journeys: Array.from({ length: 128 }, (_, index) => ({
      side: index % 2 === 0 ? "after" : "before",
      commit,
      shard: index,
      outcomes: journeys.map((journey) => ({ journey: journey.id, status: "failed" })),
      buildMs: 1,
      runMs: 1,
      isolation: long("isolation"),
      overlays: [],
    })),
    proofCode: plan.proofCode,
    verdict: "fail",
    counts: { waitedForAdmission: false, because: long("because") },
  }) as unknown as GateReport;

const filesOf = (
  item: { readonly id: string; readonly type: keyof typeof requiredRoles },
  pack: string,
) =>
  [
    ...requiredRoles[item.type],
    ...(item.type === "screenshot-pair" ? (["before-tree", "after-tree"] as const) : []),
  ].map((role, index) => ({
    role,
    path: `evidence/${item.id}/${role}.bin`,
    sha256: hash,
    bytes: 1_048_576,
    mediaType: "application/octet-stream",
    packedAt: { pack, offset: index * 1_048_576 },
  }));

export const worstCaseManifest = (journeys: ReadonlyArray<Journey>): ProofManifest => {
  const plan = worstPlan(journeys);
  const out = mkdtempSync(join(tmpdir(), "worst-outputs-"));
  try {
    assembleJourneyEvidence({ plan, reports: out, out, runs: [], checks: [] });
    const assembled = Schema.decodeUnknownSync(EvidencePlanJson)(
      readFileSync(join(out, "plan.json"), "utf8"),
    );
    const features = [...new Set(assembled.items.map((item) => item.feature))].toSorted();
    const evidence = assembled.items.map(
      (item): EvidenceItem =>
        ({
          ...item,
          status: "failed",
          detail: clipText(long(`${item.id} did not show what it should`)),
          durationMs: 600_000,
          files: filesOf(item, `packs/${item.feature}-0.pack`),
        }) as unknown as EvidenceItem,
    );
    const contractDiff = summarizeContractDiff(
      {
        root: "surface",
        base: commit,
        head: commit,
        surfaces: Array.from({ length: 200 }, (_, index) => ({
          surface: `surface-${index}.txt`,
          added: Array.from({ length: 500 }, (_, line) => long(`added ${line}`)),
          removed: Array.from({ length: 500 }, (_, line) => long(`removed ${line}`)),
        })),
      } as unknown as ContractDiff,
      { sha256: hash, bytes: 10 },
    );
    const report = worstReport(journeys, plan);
    return {
      schema: "executor-proof/v1",
      repository: "UsefulSoftwareCo/executor-next",
      subject: { _tag: "PullRequest", number: 1 },
      commits: { head: commit, base: commit, tested: commit },
      run: {
        id: "99999999999",
        attempt: 1,
        event: "pull_request",
        ref: "refs/pull/1/merge",
        workflowRef: "UsefulSoftwareCo/executor-next/.github/workflows/proof.yml@refs/pull/1/merge",
        url: "https://github.com/UsefulSoftwareCo/executor-next/actions/runs/99999999999",
      },
      builtAt: "2026-01-01T00:00:00.000Z",
      features: assembled.features,
      evidence,
      contractDiff,
      checks: report.steps.map((step) => ({ name: clipText(step.title, 200), status: "failed" })),
      timings: [],
      sizes: [],
      counts: countsOf(evidence),
      verdict: "fail",
      viewer: { path: "index.html", sha256: hash, bytes: 100_000 },
      packs: features.map((feature) => ({
        path: `packs/${feature}-0.pack`,
        sha256: hash,
        bytes: 1,
      })),
      gate: manifestGateOf(report),
      plan: manifestPlanOf(plan),
      reports: {
        gate: { path: gateReportFile, sha256: hash, bytes: 1 },
        plan: { path: gatePlanFile, sha256: hash, bytes: 1 },
      },
    } as unknown as ProofManifest;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
};

const worstUnits = (
  journeys: ReadonlyArray<Journey>,
  count: number,
): ReadonlyArray<AdmissionUnit> => {
  const longest = journeys.toSorted((left, right) => right.id.length - left.id.length);
  const members = longest.slice(0, journeyBatchLimit);
  return Array.from({ length: count }, (_, index) => ({
    kind: "journeys",
    file: [...new Set(members.map((journey) => journeyFileOf(journey.id)))].join(","),
    key: hash,
    cell: 5,
    part: index,
    runs: 50,
    estimatedMs: 240_000,
    cacheKey: `gate-adm-v2-journeys-${hash.slice(0, 40)}-c5-p${index}`,
    journeys: members.map((journey) => ({ journey: journey.id, key: hash })),
  }));
};

export const worstCaseOutputs = (journeys: ReadonlyArray<Journey>): ReadonlyArray<OutputSize> => {
  const manifest = worstCaseManifest(journeys);
  const report = worstReport(journeys, worstPlan(journeys));
  const location = notStoredLocation(manifest.run.url, long("the store refused"));
  return [
    {
      ...outputLimits.manifestBytes,
      size: Buffer.byteLength(Schema.encodeSync(ProofManifestJson)(manifest)),
    },
    { ...outputLimits.bundleFiles, size: 4 + (manifest.packs ?? []).length },
    {
      ...outputLimits.bundleBytes,
      size:
        evidenceBudgetBytes +
        outputLimits.manifestBytes.limit +
        Buffer.byteLength(boundedReportOf(report)) +
        Buffer.byteLength(boundedReportOf(worstPlan(journeys))) +
        manifest.viewer.bytes,
    },
    {
      ...outputLimits.commentCharacters,
      size: renderProofComment({ manifest, location, pullRequestHead: commit }).length,
    },
    { ...outputLimits.statusDescription, size: proofStatus(manifest).description.length },
    { ...outputLimits.jobSummaryBytes, size: Buffer.byteLength(renderMarkdown(report)) },
    {
      ...outputLimits.jobOutputBytes,
      output: "the plan job's admission-later output",
      size: Buffer.byteLength(admissionMatrixOf(worstUnits(journeys, admissionUnitsLater))),
    },
    {
      ...outputLimits.jobOutputBytes,
      output: "the plan job's admission-now output",
      size: Buffer.byteLength(admissionMatrixOf(worstUnits(journeys, admissionUnitsNow))),
    },
    {
      ...outputLimits.matrixJobs,
      output: "the admission-later matrix",
      size: admissionUnitsLater,
      cappedBy: "admissionUnitsLater, a constant the plan never exceeds whatever the suite holds",
    },
  ];
};
