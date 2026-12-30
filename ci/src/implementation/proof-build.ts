import { boundedReportOf } from "../contracts/output-limits.ts";
import { createHash } from "node:crypto";
import { DateTime, Effect, FileSystem, Path, Schema } from "effect";
import {
  ChecksJson,
  EvidencePlanJson,
  ItemResultJson,
  SizesJson,
  TimingsJson,
  evidenceLayout,
  type PlannedItem,
} from "../contracts/proof-evidence.ts";
import {
  ContractDiffJson,
  ProofManifestJson,
  contractDiffFile,
  gatePlanFile,
  gateReportFile,
  packLimitBytes,
  summarizeContractDiff,
  acceptedExtensions,
  countsOf,
  evidenceProblems,
  fileRoles,
  manifestProblems,
  mediaTypes,
  proofManifestVersion,
  unexpectedChange,
  unexpectedChangeProblem,
  manifestVerdictOf,
  type ContractDiff,
  type EvidenceFile,
  type EvidenceItem,
  type ManifestGate,
  type ManifestPlan,
  type Pack,
  type ProofManifest,
  type ProofRun,
  type ProofSubject,
} from "../contracts/proof-manifest.ts";
import { contractDiff, insideWorkTree, type ResolvedCommits } from "./proof-git.ts";
import { proofViewerHtml } from "./proof-viewer.ts";

export class BuildRefused extends Schema.TaggedError<BuildRefused>()("BuildRefused", {
  message: Schema.String,
}) {}

export type BuildInput = {
  readonly evidenceDirectory: string;
  readonly outputDirectory: string;
  readonly repositoryDirectory: string;
  readonly repository: string;
  readonly subject: ProofSubject;
  readonly commits: ResolvedCommits;
  readonly run: ProofRun;
  readonly contract:
    | {
        readonly directory: string;
        readonly root: string;
        readonly base: ResolvedCommits["base"];
        readonly head: ResolvedCommits["head"];
      }
    | { readonly computed: ContractDiff };
  readonly gate?: ManifestGate;
  readonly plan?: ManifestPlan;
  readonly reports?: { readonly gate: unknown; readonly plan: unknown };
};

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const readOptionalJson = <A>(path: string, schema: Schema.Codec<A, string>, fallback: A) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(path))) return fallback;
    return yield* Schema.decodeUnknownEffect(schema)(yield* fs.readFileString(path)).pipe(
      Effect.mapError(
        (error) => new BuildRefused({ message: `${path} is not valid: ${error.message}` }),
      ),
    );
  });

const collectItem = (input: BuildInput, planned: PlannedItem) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(input.evidenceDirectory, evidenceLayout.items, planned.id);
    const resultPath = path.join(directory, evidenceLayout.result);
    const base = {
      id: planned.id,
      feature: planned.feature,
      type: planned.type,
      surface: planned.surface,
      caption: planned.caption,
      ...(planned.viewport === undefined ? {} : { viewport: planned.viewport }),
      ...(planned.pair === undefined ? {} : { pair: planned.pair }),
    };
    if (!(yield* fs.exists(resultPath)))
      return {
        ...base,
        status: "not-run",
        detail: "No result was recorded for this planned item.",
        files: [],
      } satisfies EvidenceItem;
    const result = yield* Schema.decodeUnknownEffect(ItemResultJson)(
      yield* fs.readFileString(resultPath),
    ).pipe(
      Effect.mapError(
        (error) => new BuildRefused({ message: `${resultPath} is not valid: ${error.message}` }),
      ),
    );
    const present = new Set(yield* fs.readDirectory(directory));
    const files: Array<EvidenceFile> = [];
    for (const role of fileRoles) {
      const extension = acceptedExtensions[role].find((candidate) =>
        present.has(`${role}.${candidate}`),
      );
      if (extension === undefined) continue;
      const name = `${role}.${extension}`;
      const bytes = yield* fs.readFile(path.join(directory, name));
      const target = `evidence/${planned.id}/${name}`;
      yield* fs.makeDirectory(path.join(input.outputDirectory, "evidence", planned.id), {
        recursive: true,
      });
      yield* fs.writeFile(path.join(input.outputDirectory, target), bytes);
      files.push({
        role,
        path: target,
        sha256: sha256(bytes),
        bytes: bytes.byteLength,
        mediaType: mediaTypes[extension],
      });
    }
    const treeBytes = yield* Effect.forEach(
      files.filter((file) => file.role === "before-tree" || file.role === "after-tree"),
      (file) => fs.readFile(path.join(input.outputDirectory, file.path)),
    );
    const treeChange =
      treeBytes.length === 2
        ? Buffer.compare(Buffer.from(treeBytes[0]!), Buffer.from(treeBytes[1]!)) === 0
          ? ("unchanged" as const)
          : ("changed" as const)
        : undefined;
    const reported = {
      ...base,
      ...(treeChange === undefined ? {} : { treeChange }),
      status: result.status,
      ...(result.detail === undefined ? {} : { detail: result.detail }),
      ...(result.omitted === undefined ? {} : { omitted: result.omitted }),
      ...(result.durationMs === undefined ? {} : { durationMs: result.durationMs }),
      files,
    } satisfies EvidenceItem;
    if (result.status !== "passed") return reported;
    if (unexpectedChange(reported))
      return {
        ...reported,
        status: "failed",
        detail: `The journey passed, but ${unexpectedChangeProblem}. Either the change moved this checkpoint without saying so (record it with bun run journeys --update and commit the new tree), or the journey gives two answers for one product, which is a flake.`,
      } satisfies EvidenceItem;
    const problems = evidenceProblems(reported);
    if (problems.length === 0) return reported;
    return {
      ...reported,
      status: "evidence-missing",
      detail: `Reported passed, but ${problems.join(", ")}.`,
    } satisfies EvidenceItem;
  });

const packEvidence = (outputDirectory: string, evidence: ReadonlyArray<EvidenceItem>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const packs: Array<Pack> = [];
    const placed = new Map<string, { readonly pack: string; readonly offset: number }>();
    const features = [...new Set(evidence.map((item) => item.feature))].toSorted();
    for (const feature of features) {
      const files = evidence
        .filter((item) => item.feature === feature)
        .flatMap((item) => item.files);
      let chunks: Array<Uint8Array> = [];
      let size = 0;
      let members: Array<string> = [];
      const flush = Effect.gen(function* () {
        if (members.length === 0) return;
        const packPath = `packs/${feature}-${packs.length}.pack`;
        const bytes = Buffer.concat(chunks);
        yield* fs.makeDirectory(path.join(outputDirectory, "packs"), { recursive: true });
        yield* fs.writeFile(path.join(outputDirectory, packPath), bytes);
        packs.push({ path: packPath, sha256: sha256(bytes), bytes: bytes.byteLength });
        let offset = 0;
        for (const [index, member] of members.entries()) {
          placed.set(member, { pack: packPath, offset });
          offset += chunks[index]!.byteLength;
        }
        chunks = [];
        size = 0;
        members = [];
      });
      for (const file of files) {
        if (size > 0 && size + file.bytes > packLimitBytes) yield* flush;
        const bytes = yield* fs.readFile(path.join(outputDirectory, file.path));
        chunks.push(bytes);
        members.push(file.path);
        size += bytes.byteLength;
        yield* fs.remove(path.join(outputDirectory, file.path));
      }
      yield* flush;
    }
    yield* fs.remove(path.join(outputDirectory, "evidence"), { recursive: true, force: true });
    const packed = evidence.map((item) => ({
      ...item,
      files: item.files.map((file) => {
        const at = placed.get(file.path);
        return at === undefined ? file : { ...file, packedAt: at };
      }),
    }));
    return { evidence: packed, packs };
  });

export const buildBundle = (input: BuildInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const evidenceDirectory = yield* fs.realPath(input.evidenceDirectory);
    if (yield* insideWorkTree(evidenceDirectory))
      return yield* new BuildRefused({
        message:
          `${evidenceDirectory} is inside a git work tree. Evidence must be written by the pipeline ` +
          "outside the checkout, so files committed to a pull request cannot become proof.",
      });
    if (yield* fs.exists(input.outputDirectory))
      return yield* new BuildRefused({
        message: `${input.outputDirectory} already exists; the builder writes a fresh bundle.`,
      });
    const planPath = path.join(evidenceDirectory, evidenceLayout.plan);
    if (!(yield* fs.exists(planPath)))
      return yield* new BuildRefused({ message: `${planPath} is missing; nothing was planned.` });
    const plan = yield* Schema.decodeUnknownEffect(EvidencePlanJson)(
      yield* fs.readFileString(planPath),
    ).pipe(
      Effect.mapError(
        (error) => new BuildRefused({ message: `${planPath} is not valid: ${error.message}` }),
      ),
    );
    yield* fs.makeDirectory(input.outputDirectory, { recursive: true });
    const resolved = { ...input, evidenceDirectory };
    const collected = yield* Effect.forEach(plan.items, (item) => collectItem(resolved, item));
    const { evidence, packs } = yield* packEvidence(input.outputDirectory, collected);
    const checks = yield* readOptionalJson(
      path.join(evidenceDirectory, evidenceLayout.checks),
      ChecksJson,
      [],
    );
    const timings = yield* readOptionalJson(
      path.join(evidenceDirectory, evidenceLayout.timings),
      TimingsJson,
      [],
    );
    const sizes = yield* readOptionalJson(
      path.join(evidenceDirectory, evidenceLayout.sizes),
      SizesJson,
      [],
    );
    const diff =
      "computed" in input.contract
        ? input.contract.computed
        : yield* contractDiff(
            input.contract.directory,
            input.contract.base,
            input.contract.head,
            input.contract.root,
          );
    const diffBytes = new TextEncoder().encode(Schema.encodeSync(ContractDiffJson)(diff));
    yield* fs.writeFile(path.join(input.outputDirectory, contractDiffFile), diffBytes);
    const summarized = summarizeContractDiff(diff, {
      sha256: sha256(diffBytes),
      bytes: diffBytes.byteLength,
    });
    const reportRefs =
      input.reports === undefined
        ? undefined
        : yield* Effect.gen(function* () {
            const refOf = (name: string, value: unknown) =>
              Effect.gen(function* () {
                const bytes = new TextEncoder().encode(boundedReportOf(value));
                yield* fs.writeFile(path.join(input.outputDirectory, name), bytes);
                return { path: name, sha256: sha256(bytes), bytes: bytes.byteLength };
              });
            return {
              gate: yield* refOf(gateReportFile, input.reports!.gate),
              plan: yield* refOf(gatePlanFile, input.reports!.plan),
            };
          });
    const viewerBytes = new TextEncoder().encode(proofViewerHtml);
    yield* fs.writeFile(path.join(input.outputDirectory, "index.html"), viewerBytes);
    const manifest: ProofManifest = {
      schema: proofManifestVersion,
      repository: input.repository,
      subject: input.subject,
      commits: input.commits,
      run: input.run,
      builtAt: DateTime.formatIso(yield* DateTime.now),
      features: plan.features,
      evidence,
      contractDiff: summarized,
      checks,
      timings,
      sizes,
      counts: countsOf(evidence),
      ...manifestVerdictOf({
        gate: input.gate,
        evidence,
        checks,
        plan: input.plan,
        proofCodeTouched:
          input.plan?.proofCode.touched === true || input.gate?.proofCode.touched === true,
      }),
      viewer: { path: "index.html", sha256: sha256(viewerBytes), bytes: viewerBytes.byteLength },
      ...(packs.length === 0 ? {} : { packs }),
      ...(input.gate === undefined ? {} : { gate: input.gate }),
      ...(input.plan === undefined ? {} : { plan: input.plan }),
      ...(reportRefs === undefined ? {} : { reports: reportRefs }),
    };
    const problems = manifestProblems(manifest);
    if (problems.length > 0)
      return yield* new BuildRefused({
        message: `The manifest is inconsistent: ${problems.join("; ")}`,
      });
    yield* fs.writeFileString(
      path.join(input.outputDirectory, "manifest.json"),
      Schema.encodeSync(ProofManifestJson)(manifest),
    );
    return manifest;
  });
