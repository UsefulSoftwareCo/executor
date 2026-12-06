import { Schema } from "effect";
import { AdmissionKind, GateVerdict } from "./gate.ts";

export const proofManifestVersion = "executor-proof/v1";

export const CommitSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)).pipe(
  Schema.brand("CommitSha"),
);
export type CommitSha = typeof CommitSha.Type;

export const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const EvidenceId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,79}$/u),
).pipe(Schema.brand("EvidenceId"));
export type EvidenceId = typeof EvidenceId.Type;

export const BundlePath = Schema.String.check(
  Schema.isPattern(/^(?:[a-z0-9][a-z0-9._-]{0,79}\/){0,4}[a-z0-9][a-z0-9._-]{0,79}$/u),
);
export type BundlePath = typeof BundlePath.Type;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Milliseconds = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

export const evidenceTypes = [
  "screenshot-pair",
  "video",
  "trace",
  "cli-transcript",
  "mcp-transcript",
  "api-transcript",
  "desktop-transcript",
] as const;
export const EvidenceType = Schema.Literals(evidenceTypes);
export type EvidenceType = typeof EvidenceType.Type;

export const surfaces = ["web", "desktop", "cli", "mcp", "api"] as const;
export const Surface = Schema.Literals(surfaces);
export type Surface = typeof Surface.Type;

export const fileRoles = [
  "before",
  "after",
  "before-tree",
  "after-tree",
  "video",
  "poster",
  "trace",
  "transcript",
] as const;

export const treeRoles: ReadonlyArray<FileRole> = ["before-tree", "after-tree"];
export const FileRole = Schema.Literals(fileRoles);
export type FileRole = typeof FileRole.Type;

export const requiredRoles: { readonly [Type in EvidenceType]: ReadonlyArray<FileRole> } = {
  "screenshot-pair": ["before", "after"],
  video: ["video", "poster"],
  trace: ["trace"],
  "cli-transcript": ["transcript"],
  "mcp-transcript": ["transcript"],
  "api-transcript": ["transcript"],
  "desktop-transcript": ["transcript"],
};

export const surfaceOfJourney = (surface: string): Surface => {
  const kind = surface.slice(surface.lastIndexOf("-") + 1);
  if (!(surfaces as ReadonlyArray<string>).includes(kind))
    throw new Error(
      `the journey surface ${JSON.stringify(surface)} names no evidence kind; a surface is <product>-<kind> or <kind>, with kind one of ${surfaces.join(", ")}`,
    );
  return kind as Surface;
};

export const transcriptTypeOf = (surface: Surface): EvidenceType | undefined =>
  surface === "cli"
    ? "cli-transcript"
    : surface === "mcp"
      ? "mcp-transcript"
      : surface === "api"
        ? "api-transcript"
        : surface === "desktop"
          ? "desktop-transcript"
          : undefined;

export const mediaTypes = {
  png: "image/png",
  webp: "image/webp",
  jpg: "image/jpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  zip: "application/zip",
  txt: "text/plain; charset=utf-8",
  json: "application/json",
  html: "text/html; charset=utf-8",
} as const;
export type FileExtension = keyof typeof mediaTypes;

export const acceptedExtensions: { readonly [Role in FileRole]: ReadonlyArray<FileExtension> } = {
  before: ["png", "webp", "jpg"],
  after: ["png", "webp", "jpg"],
  "before-tree": ["txt"],
  "after-tree": ["txt"],
  poster: ["png", "webp", "jpg"],
  video: ["mp4", "webm"],
  trace: ["zip"],
  transcript: ["txt", "json"],
};

export const PackedAt = Schema.Struct({ pack: BundlePath, offset: Count });

export const EvidenceFile = Schema.Struct({
  role: FileRole,
  path: BundlePath,
  sha256: Sha256,
  bytes: Count,
  mediaType: Schema.String,
  packedAt: Schema.optionalKey(PackedAt),
});

export const Pack = Schema.Struct({ path: BundlePath, sha256: Sha256, bytes: Count });
export type Pack = typeof Pack.Type;
export const packMediaType = "application/octet-stream";
export const packLimitBytes = 40 * 1024 * 1024;
export type EvidenceFile = typeof EvidenceFile.Type;

export const reportedStatuses = ["passed", "failed", "skipped"] as const;
export const ReportedStatus = Schema.Literals(reportedStatuses);
export type ReportedStatus = typeof ReportedStatus.Type;

export const EvidenceStatus = Schema.Literals([...reportedStatuses, "not-run", "evidence-missing"]);
export type EvidenceStatus = typeof EvidenceStatus.Type;

export const PairExpectation = Schema.Literals(["changed", "unchanged", "new", "open"]);
export type PairExpectation = typeof PairExpectation.Type;
export const TreeChange = Schema.Literals(["changed", "unchanged"]);

export const EvidenceItem = Schema.Struct({
  id: EvidenceId,
  feature: Schema.NonEmptyString,
  type: EvidenceType,
  surface: Surface,
  caption: Schema.NonEmptyString,
  viewport: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9]{2,5}x[0-9]{2,5}$/u))),
  pair: Schema.optionalKey(Schema.Struct({ expected: PairExpectation })),
  treeChange: Schema.optionalKey(TreeChange),
  status: EvidenceStatus,
  detail: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Milliseconds),
  files: Schema.Array(EvidenceFile),
  omitted: Schema.optionalKey(Schema.Struct({ reason: Schema.String, keptIn: Schema.String })),
});
export type EvidenceItem = typeof EvidenceItem.Type;

export const Feature = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  plannedBecause: Schema.Array(Schema.String),
});
export type Feature = typeof Feature.Type;

export const SurfaceDiff = Schema.Struct({
  surface: Schema.NonEmptyString,
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  addedCount: Schema.optionalKey(Count),
  removedCount: Schema.optionalKey(Count),
});
export type SurfaceDiff = typeof SurfaceDiff.Type;

export const contractDiffFile = "contract-diff.json";
export const contractLinesInManifest = 30;
export const contractSurfacesInManifest = 40;
export const contractLinesInManifestTotal = 400;

export const manifestBounds = {
  listed: 16,
  paths: 8,
  textCharacters: 400,
  reasons: 3,
} as const;

export const clipText = (text: string, characters: number = manifestBounds.textCharacters) =>
  text.length <= characters ? text : `${text.slice(0, characters - 1)}…`;

export const gateReportFile = "gate-report.json";
export const gatePlanFile = "gate-plan.json";

export const BundleFileRef = Schema.Struct({
  path: Schema.NonEmptyString,
  sha256: Sha256,
  bytes: Count,
});
export type BundleFileRef = typeof BundleFileRef.Type;

export const ProofCodeSummary = Schema.Struct({
  touched: Schema.Boolean,
  paths: Schema.Array(Schema.String),
  pathCount: Count,
});
export type ProofCodeSummary = typeof ProofCodeSummary.Type;

export const proofCodeSummaryOf = (proofCode: {
  readonly touched: boolean;
  readonly paths: ReadonlyArray<string>;
}): ProofCodeSummary => ({
  touched: proofCode.touched,
  paths: proofCode.paths.slice(0, manifestBounds.paths).map((path) => clipText(path, 200)),
  pathCount: proofCode.paths.length,
});

export const ManifestGate = Schema.Struct({
  verdict: GateVerdict,
  totalMs: Milliseconds,
  steps: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      outcome: Schema.Literals(["passed", "failed", "not-run"]),
      blocking: Schema.Boolean,
      durationMs: Milliseconds,
      reproduce: Schema.String,
      next: Schema.optionalKey(Schema.String),
    }),
  ),
  stepCount: Count,
  failingStepCount: Count,
  tests: Schema.optionalKey(
    Schema.Struct({
      passed: Count,
      failed: Count,
      files: Count,
      seed: Schema.Number,
      replay: Schema.String,
      failures: Schema.Array(
        Schema.Struct({
          file: Schema.String,
          name: Schema.String,
          error: Schema.String,
          replay: Schema.String,
        }),
      ),
      failureCount: Count,
      breaches: Count,
    }),
  ),
  admissions: Schema.Struct({
    byState: Schema.Array(Schema.Struct({ state: Schema.String, count: Count })),
    open: Schema.Array(
      Schema.Struct({
        kind: AdmissionKind,
        file: Schema.String,
        journey: Schema.optionalKey(Schema.String),
        state: Schema.String,
        done: Count,
        units: Count,
        failedRuns: Count,
        reproduce: Schema.String,
        detail: Schema.optionalKey(Schema.String),
      }),
    ),
    openCount: Count,
  }),
  journeys: Schema.Array(
    Schema.Struct({
      side: Schema.String,
      commit: Schema.String,
      machines: Count,
      passed: Count,
      total: Count,
      slowestRunMs: Milliseconds,
      notStarted: Schema.optionalKey(
        Schema.Array(Schema.Struct({ machine: Count, error: Schema.String })),
      ),
      productDied: Schema.optionalKey(
        Schema.Array(Schema.Struct({ machine: Count, cause: Schema.String })),
      ),
    }),
  ),
  proofCode: ProofCodeSummary,
  counts: Schema.optionalKey(
    Schema.Struct({ waitedForAdmission: Schema.Boolean, because: Schema.String }),
  ),
});
export type ManifestGate = typeof ManifestGate.Type;

export const ContractDiff = Schema.Struct({
  root: Schema.NonEmptyString,
  base: CommitSha,
  head: CommitSha,
  surfaces: Schema.Array(SurfaceDiff),
  file: Schema.optionalKey(
    Schema.Struct({ path: Schema.Literal(contractDiffFile), sha256: Sha256, bytes: Count }),
  ),
});
export type ContractDiff = typeof ContractDiff.Type;
export const ContractDiffJson = Schema.fromJsonString(ContractDiff);

export const addedCountOf = (surface: SurfaceDiff) => surface.addedCount ?? surface.added.length;
export const removedCountOf = (surface: SurfaceDiff) =>
  surface.removedCount ?? surface.removed.length;

export const summarizeContractDiff = (
  diff: ContractDiff,
  file: { readonly sha256: string; readonly bytes: number },
): ContractDiff => {
  let left = contractLinesInManifestTotal;
  return {
    ...diff,
    surfaces: diff.surfaces.map((surface, index) => {
      const room = index < contractSurfacesInManifest ? Math.min(contractLinesInManifest, left) : 0;
      const removed = surface.removed.slice(0, room).map((line) => clipText(line));
      const added = surface.added
        .slice(0, Math.max(0, room - removed.length))
        .map((line) => clipText(line));
      left -= removed.length + added.length;
      return {
        surface: surface.surface,
        added,
        removed,
        addedCount: surface.added.length,
        removedCount: surface.removed.length,
      };
    }),
    file: { path: contractDiffFile, ...file },
  };
};

export const contractDiffTruncated = (diff: ContractDiff) =>
  diff.surfaces.some(
    (surface) =>
      addedCountOf(surface) > surface.added.length ||
      removedCountOf(surface) > surface.removed.length,
  );

export const CheckStatus = Schema.Literals(["passed", "failed", "skipped"]);
export const Check = Schema.Struct({
  name: Schema.NonEmptyString,
  status: CheckStatus,
  durationMs: Schema.optionalKey(Milliseconds),
  url: Schema.optionalKey(Schema.String),
});
export type Check = typeof Check.Type;

export const Timing = Schema.Struct({
  name: Schema.NonEmptyString,
  baseMs: Schema.optionalKey(Milliseconds),
  headMs: Milliseconds,
});
export type Timing = typeof Timing.Type;

export const Size = Schema.Struct({
  name: Schema.NonEmptyString,
  baseBytes: Schema.optionalKey(Count),
  headBytes: Count,
});
export type Size = typeof Size.Type;

export const Verdict = Schema.Literals(["pass", "fail", "inconclusive"]);
export type Verdict = typeof Verdict.Type;

export const Counts = Schema.Struct({
  planned: Count,
  passed: Count,
  failed: Count,
  skipped: Count,
  notRun: Count,
  evidenceMissing: Count,
});
export type Counts = typeof Counts.Type;

export const ProofSubject = Schema.Union([
  Schema.TaggedStruct("PullRequest", { number: Schema.Int }),
  Schema.TaggedStruct("Rehearsal", {
    branch: Schema.NonEmptyString,
    postedOn: Schema.Int,
  }),
  Schema.TaggedStruct("Mainline", { branch: Schema.NonEmptyString }),
]);
export type ProofSubject = typeof ProofSubject.Type;

export const ProofRun = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/u)),
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  event: Schema.NonEmptyString,
  ref: Schema.NonEmptyString,
  workflowRef: Schema.NonEmptyString,
  url: Schema.NonEmptyString,
});
export type ProofRun = typeof ProofRun.Type;

export const ManifestPlan = Schema.Struct({
  considered: Count,
  shared: Schema.optionalKey(Schema.Array(Schema.String)),
  planned: Schema.Array(
    Schema.Struct({
      journey: Schema.NonEmptyString,
      expectedChanged: Schema.Array(Schema.String),
    }),
  ),
  notAffected: Count,
  proofCode: ProofCodeSummary,
});
export type ManifestPlan = typeof ManifestPlan.Type;

export const ProofManifest = Schema.Struct({
  schema: Schema.Literal(proofManifestVersion),
  repository: Schema.NonEmptyString,
  subject: ProofSubject,
  commits: Schema.Struct({ head: CommitSha, base: CommitSha, tested: CommitSha }),
  run: ProofRun,
  builtAt: Schema.NonEmptyString,
  features: Schema.Array(Feature),
  evidence: Schema.Array(EvidenceItem),
  contractDiff: ContractDiff,
  checks: Schema.Array(Check),
  timings: Schema.Array(Timing),
  sizes: Schema.Array(Size),
  counts: Counts,
  verdict: Verdict,
  verdictFrom: Schema.optionalKey(Schema.Literals(["gate", "evidence"])),
  viewer: Schema.Struct({ path: Schema.Literal("index.html"), sha256: Sha256, bytes: Count }),
  packs: Schema.optionalKey(Schema.Array(Pack)),
  gate: Schema.optionalKey(ManifestGate),
  plan: Schema.optionalKey(ManifestPlan),
  reports: Schema.optionalKey(Schema.Struct({ gate: BundleFileRef, plan: BundleFileRef })),
});
export type ProofManifest = typeof ProofManifest.Type;

export const ProofManifestJson = Schema.fromJsonString(ProofManifest);

const fnv1a64 = (text: string) => {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
};

let contract: { readonly version: string; readonly fingerprint: string } | undefined;

export const proofContract = () => {
  contract ??= {
    version: proofManifestVersion,
    fingerprint: fnv1a64(JSON.stringify(Schema.toJsonSchemaDocument(ProofManifest))),
  };
  return contract;
};

export const ProofContract = Schema.Struct({ version: Schema.String, fingerprint: Schema.String });

export const unexpectedChangeProblem =
  "the accessibility tree changed, and the plan expected it unchanged";

export const unexpectedChange = (item: EvidenceItem) =>
  item.pair?.expected === "unchanged" && item.treeChange === "changed";

export const evidenceProblems = (item: EvidenceItem): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const fresh = item.pair?.expected === "new";
  for (const role of item.omitted === undefined ? requiredRoles[item.type] : []) {
    const file = item.files.find((candidate) => candidate.role === role);
    if (fresh && role === "before" && file === undefined) continue;
    if (file === undefined) problems.push(`no ${role} file`);
    else if (file.bytes === 0) problems.push(`${role} file is empty`);
  }
  if (item.type === "screenshot-pair" && item.pair === undefined)
    problems.push("a screenshot pair must say whether it expects a change");
  const roles = item.files.map((file) => file.role);
  const trees = roles.filter((role) => treeRoles.includes(role));
  if (trees.length > 0 && item.type !== "screenshot-pair")
    problems.push("only a screenshot pair carries accessibility trees");
  if (trees.length === 1 && !(fresh && trees[0] === "after-tree" && !roles.includes("before")))
    problems.push("an accessibility tree needs its other side");
  if (unexpectedChange(item)) problems.push(unexpectedChangeProblem);
  if (new Set(roles).size !== roles.length) problems.push("a file role appears twice");
  return problems;
};

export const countsOf = (evidence: ReadonlyArray<EvidenceItem>): Counts => ({
  planned: evidence.length,
  passed: evidence.filter((item) => item.status === "passed").length,
  failed: evidence.filter((item) => item.status === "failed").length,
  skipped: evidence.filter((item) => item.status === "skipped").length,
  notRun: evidence.filter((item) => item.status === "not-run").length,
  evidenceMissing: evidence.filter((item) => item.status === "evidence-missing").length,
});

const evidenceVerdict = (
  evidence: ReadonlyArray<EvidenceItem>,
  checks: ReadonlyArray<Check>,
  plan: ManifestPlan | undefined,
): Verdict => {
  if (evidence.some((item) => item.status === "failed")) return "fail";
  if (checks.some((check) => check.status === "failed")) return "fail";
  if (checks.some((check) => check.status === "skipped")) return "inconclusive";
  if (evidence.length === 0)
    return plan !== undefined && plan.planned.length === 0 && checks.length > 0
      ? "pass"
      : "inconclusive";
  const settled = evidence.every(
    (item) => item.status === "passed" && evidenceProblems(item).length === 0,
  );
  return settled ? "pass" : "inconclusive";
};

export const verdictOf = (
  evidence: ReadonlyArray<EvidenceItem>,
  checks: ReadonlyArray<Check>,
  plan?: ManifestPlan,
  proofCodeTouched: boolean = plan?.proofCode.touched === true,
): Verdict => {
  const verdict = evidenceVerdict(evidence, checks, plan);
  return verdict === "pass" && proofCodeTouched ? "inconclusive" : verdict;
};

export const manifestVerdictOf = (input: {
  readonly gate: Pick<ManifestGate, "verdict"> | undefined;
  readonly evidence: ReadonlyArray<EvidenceItem>;
  readonly checks: ReadonlyArray<Check>;
  readonly plan: ManifestPlan | undefined;
  readonly proofCodeTouched: boolean;
}): { readonly verdict: Verdict; readonly verdictFrom: "gate" | "evidence" } =>
  input.gate !== undefined
    ? { verdict: input.gate.verdict, verdictFrom: "gate" }
    : {
        verdict: verdictOf(input.evidence, input.checks, input.plan, input.proofCodeTouched),
        verdictFrom: "evidence",
      };

export const ownerReviewReasons = (manifest: Pick<ProofManifest, "plan" | "gate">) => [
  ...(manifest.plan?.proofCode.touched === true || manifest.gate?.proofCode.touched === true
    ? ["it changes proof code"]
    : []),
  ...(manifest.gate?.admissions.open
    .filter((admission) => admission.state === "awaits-owner")
    .map(
      (admission) =>
        `the ${admission.file} check found a test too slow to finish one run${admission.detail === undefined ? "" : ` (${admission.detail.split(";")[0]})`}`,
    ) ?? []),
  ...(manifest.gate?.journeys.flatMap((side) =>
    side.notStarted === undefined || side.notStarted.length === 0
      ? []
      : [
          `the base's product did not build or start on ${side.notStarted.length === 1 ? "1 machine" : `${side.notStarted.length} machines`}, so nothing was compared there (${side.notStarted[0]!.error})`,
        ],
  ) ?? []),
  ...(manifest.gate?.journeys.flatMap((side) =>
    side.productDied === undefined || side.productDied.length === 0
      ? []
      : [
          `a Cloud worker died while the base ran on ${side.productDied.length === 1 ? "1 machine" : `${side.productDied.length} machines`}, so what was compared there is in doubt (${side.productDied[0]!.cause})`,
        ],
  ) ?? []),
];

export const ownerReviewTopics = (manifest: Pick<ProofManifest, "plan" | "gate">) => [
  ...(manifest.plan?.proofCode.touched === true || manifest.gate?.proofCode.touched === true
    ? ["proof code"]
    : []),
  ...(manifest.gate?.admissions.open.some((admission) => admission.state === "awaits-owner")
    ? ["a harness check's too-slow test"]
    : []),
  ...(manifest.gate?.journeys.flatMap((side) =>
    side.notStarted === undefined || side.notStarted.length === 0
      ? []
      : [
          `the base did not build or start on ${side.notStarted.length === 1 ? "1 machine" : `${side.notStarted.length} machines`}`,
        ],
  ) ?? []),
  ...(manifest.gate?.journeys.some(
    (side) => side.productDied !== undefined && side.productDied.length > 0,
  )
    ? ["a Cloud worker that died on the base"]
    : []),
];

export const needsOwnerReview = (manifest: Pick<ProofManifest, "plan" | "gate">) =>
  ownerReviewReasons(manifest).length > 0;

export const proofCodeTouchedIn = (manifest: Pick<ProofManifest, "plan" | "gate">) =>
  manifest.plan?.proofCode.touched === true || manifest.gate?.proofCode.touched === true;

export const verdictReason = (
  manifest: Pick<ProofManifest, "evidence" | "checks" | "plan"> &
    Partial<Pick<ProofManifest, "gate">>,
) => {
  const verdict = verdictOf(
    manifest.evidence,
    manifest.checks,
    manifest.plan,
    proofCodeTouchedIn(manifest),
  );
  if (
    verdict === "inconclusive" &&
    evidenceVerdict(manifest.evidence, manifest.checks, manifest.plan) === "pass"
  )
    return "the change touches the code that produces this proof, so the proof cannot pass on its own word; a person who owns that code must review it";
  if (verdict === "pass" && manifest.evidence.length === 0)
    return "no behavior a journey covers is affected, and every check passed";
  return undefined;
};

export const manifestProblems = (manifest: ProofManifest): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const ids = manifest.evidence.map((item) => item.id);
  if (new Set(ids).size !== ids.length) problems.push("two evidence items share an id");
  const paths = manifest.evidence.flatMap((item) => item.files.map((file) => file.path));
  if (new Set(paths).size !== paths.length) problems.push("two files share a path");
  for (const path of paths)
    if (
      path === manifest.viewer.path ||
      path === "manifest.json" ||
      path === contractDiffFile ||
      path === gateReportFile ||
      path === gatePlanFile
    )
      problems.push(`evidence file ${path} overwrites a bundle file`);
  const features = new Set(manifest.features.map((feature) => feature.id));
  for (const item of manifest.evidence) {
    if (!features.has(item.feature))
      problems.push(`${item.id} names feature ${item.feature}, which is not planned`);
    if (item.status === "passed")
      for (const problem of evidenceProblems(item))
        problems.push(`${item.id} passed with ${problem}`);
  }
  const counts = countsOf(manifest.evidence);
  if (JSON.stringify(counts) !== JSON.stringify(manifest.counts))
    problems.push("the counts do not match the evidence");
  if (
    manifest.gate !== undefined &&
    manifest.plan !== undefined &&
    manifest.gate.proofCode.touched !== manifest.plan.proofCode.touched
  )
    problems.push("the plan and the gate disagree on whether proof code changed");
  const itemIds = manifest.evidence.map((item) => item.id as string);
  for (const planned of manifest.plan?.planned ?? [])
    if (!itemIds.some((id) => id.startsWith(`${planned.journey}.`)))
      problems.push(`journey ${planned.journey} is planned but has no evidence item`);
  const packs = new Map((manifest.packs ?? []).map((pack) => [pack.path, pack]));
  if (packs.size !== (manifest.packs ?? []).length) problems.push("two packs share a path");
  for (const pack of packs.keys())
    if (
      paths.includes(pack) ||
      pack === manifest.viewer.path ||
      pack === contractDiffFile ||
      pack === gateReportFile ||
      pack === gatePlanFile
    )
      problems.push(`pack ${pack} has the path of another file`);
  for (const member of packedMembers(manifest)) {
    const pack = packs.get(member.pack);
    if (pack === undefined)
      problems.push(`${member.path} is packed in ${member.pack}, which the manifest does not list`);
    else if (member.offset + member.bytes > pack.bytes)
      problems.push(`${member.path} reaches past the end of ${member.pack}`);
  }
  if (contractDiffTruncated(manifest.contractDiff) && manifest.contractDiff.file === undefined)
    problems.push("the contract diff is cut short but names no file with the rest");
  const decided = manifestVerdictOf({
    gate: manifest.verdictFrom === "gate" ? manifest.gate : undefined,
    evidence: manifest.evidence,
    checks: manifest.checks,
    plan: manifest.plan,
    proofCodeTouched: proofCodeTouchedIn(manifest),
  });
  if (decided.verdict !== manifest.verdict)
    problems.push(
      decided.verdictFrom === "gate"
        ? `the verdict says ${manifest.verdict} but the gate decided ${decided.verdict}`
        : `the verdict says ${manifest.verdict} but the evidence gives ${decided.verdict}`,
    );
  if (manifest.verdictFrom === "gate" && manifest.gate === undefined)
    problems.push("the verdict says the gate decided it, but the manifest carries no gate");
  return problems;
};

export const bundleFiles = (manifest: ProofManifest) => [
  { path: manifest.viewer.path, sha256: manifest.viewer.sha256, bytes: manifest.viewer.bytes },
  ...(manifest.contractDiff.file === undefined ? [] : [manifest.contractDiff.file]),
  ...(manifest.reports === undefined ? [] : [manifest.reports.gate, manifest.reports.plan]),
  ...(manifest.packs ?? []),
  ...manifest.evidence.flatMap((item) =>
    item.files
      .filter((file) => file.packedAt === undefined)
      .map((file) => ({ path: file.path, sha256: file.sha256, bytes: file.bytes })),
  ),
];

export const packedMembers = (manifest: ProofManifest) =>
  manifest.evidence.flatMap((item) =>
    item.files.flatMap((file) =>
      file.packedAt === undefined
        ? []
        : [
            {
              path: file.path,
              pack: file.packedAt.pack,
              offset: file.packedAt.offset,
              bytes: file.bytes,
              sha256: file.sha256,
              mediaType: file.mediaType,
            },
          ],
    ),
  );

export type ContractRecord = {
  readonly version: string;
  readonly fingerprint: string;
  readonly previous: ReadonlyArray<string>;
};

export const contractRelation = (
  store: { readonly version: string; readonly fingerprint: string },
  record: ContractRecord,
): "same" | "behind" | "newer-or-other" =>
  store.version === record.version && store.fingerprint === record.fingerprint
    ? "same"
    : store.version === record.version && record.previous.includes(store.fingerprint)
      ? "behind"
      : "newer-or-other";
