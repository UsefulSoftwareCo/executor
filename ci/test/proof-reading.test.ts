import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { GateReport, JourneyOutcome } from "../src/contracts/gate.ts";
import {
  CommitSha,
  EvidenceId,
  type ContractDiff,
  type EvidenceItem,
  type ProofManifest,
} from "../src/contracts/proof-manifest.ts";
import {
  claimsOf,
  proofShowBounds,
  proofShowExitCodes,
  readProof,
  renderProof,
  type TestEvidence,
} from "../src/contracts/proof-reading.ts";
import declarations from "./proof-reading.verifies.ts";

const head = "1a".repeat(20);
const base = "4d".repeat(20);
const zeros = "0".repeat(64);
const viewer = "https://proof.invalid/b/example/";

const index = (size: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: size - 1 }));
const count = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }));

const proofKinds = ["journey", "blocked", "none"] as const;
type ProofKind = (typeof proofKinds)[number];

const behaviorOf = (position: number) => `area.feature-${position}/behavior-${position}`;
const journeyOf = (position: number) => `feature-${position}.web`;

const mapLine = (position: number, kind: ProofKind, version = 0) =>
  `- \`${behaviorOf(position)}\` (${version === 0 ? "works" : "refuses"}): ${
    kind === "journey"
      ? `journey \`${journeyOf(position)}\``
      : kind === "blocked"
        ? `blocked: needs a seam ${position}`
        : "none"
  }`;

const diffOf = (
  surfaces: ReadonlyArray<{
    readonly surface: string;
    readonly added: ReadonlyArray<string>;
    readonly removed: ReadonlyArray<string>;
  }>,
): ContractDiff => ({
  root: "surface",
  base: Schema.decodeSync(CommitSha)(base),
  head: Schema.decodeSync(CommitSha)(head),
  surfaces: surfaces.map((surface) => ({ ...surface })),
});

const item = (
  id: string,
  status: EvidenceItem["status"],
  tree: "changed" | "unchanged",
  expected: "changed" | "unchanged" = "unchanged",
): EvidenceItem => ({
  id: Schema.decodeSync(EvidenceId)(id),
  feature: "area.feature",
  type: "screenshot-pair",
  surface: "web",
  caption: id,
  pair: { expected },
  treeChange: tree,
  status,
  files: [],
});

const outcome = (journey: string, status: JourneyOutcome["status"]): JourneyOutcome => ({
  journey,
  file: "journeys/test/sample.journey.ts",
  status,
  durationMs: 1,
  checkpoints: ["opened"],
});

const reportOf = (
  headOutcomes: ReadonlyArray<JourneyOutcome>,
  baseOutcomes: ReadonlyArray<JourneyOutcome>,
): GateReport => ({
  schema: "executor-gate/v1",
  commits: { head, base, tested: head },
  tree: base,
  platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
  startedAt: "2027-01-01T00:00:00Z",
  totalMs: 1,
  steps: [],
  journeys: [
    {
      side: "after",
      shard: 0,
      commit: head,
      files: [],
      isolation: "namespace",
      buildMs: 1,
      runMs: 1,
      overlays: [],
      outcomes: [...headOutcomes],
      replay: "bun run journeys",
    },
    {
      side: "before",
      shard: 0,
      commit: base,
      files: [],
      isolation: "namespace",
      buildMs: 1,
      runMs: 1,
      overlays: [],
      outcomes: [...baseOutcomes],
      replay: "bun run journeys",
    },
  ],
  proofCode: { touched: false, paths: [] },
  verdict: "pass",
});

const manifestOf = (
  evidence: ReadonlyArray<EvidenceItem>,
  planned: ReadonlyArray<string>,
  diff: ContractDiff,
): ProofManifest => ({
  schema: "executor-proof/v1",
  repository: "example/repository",
  subject: { _tag: "PullRequest", number: 7 },
  commits: {
    head: Schema.decodeSync(CommitSha)(head),
    base: Schema.decodeSync(CommitSha)(base),
    tested: Schema.decodeSync(CommitSha)(head),
  },
  run: {
    id: "1001",
    attempt: 1,
    event: "pull_request",
    ref: "refs/pull/7/merge",
    workflowRef: "example/repository/.github/workflows/proof.yml@refs/pull/7/merge",
    url: "https://forge.invalid/runs/1001",
  },
  builtAt: "2027-01-01T00:00:00Z",
  features: [],
  evidence: [...evidence],
  contractDiff: diff,
  checks: [],
  timings: [],
  sizes: [],
  counts: { planned: 0, passed: 0, failed: 0, skipped: 0, notRun: 0, evidenceMissing: 0 },
  verdict: "pass",
  viewer: { path: "index.html", sha256: zeros, bytes: 1 },
  plan: {
    considered: planned.length,
    planned: planned.map((journey) => ({ journey, expectedChanged: [] })),
    notAffected: 0,
    proofCode: { touched: false, paths: [], pathCount: 0 },
  },
});

const notListed: TestEvidence = { listed: false };

const runStates = ["passed", "failed", "not-run", "absent"] as const;

tests(declarations, {
  "claims-from-the-map": property(
    {
      added: Schema.Array(index(3)).check(Schema.isBetweenLength(0, 8)),
      removed: Schema.Array(index(3)).check(Schema.isBetweenLength(0, 8)),
      noise: count(4),
    },
    ({ added, removed, noise }) =>
      Effect.sync(() => {
        const addedLines = added.map((kind, position) => mapLine(position, proofKinds[kind]!));
        const removedLines = removed.map((kind, position) =>
          mapLine(position, proofKinds[kind]!, 1),
        );
        const table = Array.from({ length: noise }, (_, row) => `| \`mcp\` | ${row} | 1 |`);
        const claims = claimsOf(
          diffOf([
            { surface: "features", added: [mapLine(99, "none")], removed: [] },
            {
              surface: "journeys",
              added: [...table, ...addedLines],
              removed: [...table, ...removedLines],
            },
          ]),
        );
        const expected = Math.max(added.length, removed.length);
        expect(claims.length).toBe(expected);
        for (let position = 0; position < expected; position += 1) {
          const claim = claims.find((candidate) => candidate.behavior === behaviorOf(position));
          expect(claim).toBeDefined();
          const inAdded = position < added.length;
          const inRemoved = position < removed.length;
          expect(claim?.change).toBe(
            inAdded && inRemoved ? "changed" : inAdded ? "added" : "removed",
          );
          const kind = proofKinds[(inAdded ? added : removed)[position]!]!;
          expect(claim?.map.by).toBe(kind === "journey" ? "journeys" : kind);
        }
        expect(claims.some((claim) => claim.behavior === behaviorOf(99))).toBe(false);
      }),
  ),
  "unproven-claims-named": property(
    {
      claims: Schema.Array(
        Schema.Struct({ kind: index(3), head: index(4), checkpoint: index(3) }),
      ).check(Schema.isBetweenLength(0, 10)),
      extraMoved: index(3),
    },
    ({ claims, extraMoved }) =>
      Effect.sync(() => {
        const evidence: Array<EvidenceItem> = [];
        const headOutcomes: Array<JourneyOutcome> = [];
        claims.forEach((claim, position) => {
          if (proofKinds[claim.kind] !== "journey") return;
          const state = runStates[claim.head]!;
          if (state === "absent") return;
          headOutcomes.push(outcome(journeyOf(position), state));
          evidence.push(
            item(
              `${journeyOf(position)}.opened`,
              claim.checkpoint === 1 ? "failed" : "passed",
              claim.checkpoint === 2 ? "changed" : "unchanged",
            ),
          );
        });
        headOutcomes.push(outcome("other.web", "passed"));
        evidence.push(
          item(
            "other.web.opened",
            "passed",
            extraMoved === 0 ? "unchanged" : "changed",
            extraMoved === 2 ? "changed" : "unchanged",
          ),
        );
        const diff = diffOf([
          {
            surface: "journeys",
            added: claims.map((claim, position) => mapLine(position, proofKinds[claim.kind]!)),
            removed: [],
          },
        ]);
        const reading = readProof({
          manifest: manifestOf(evidence, [], diff),
          report: reportOf(headOutcomes, []),
          diff,
          diffComplete: true,
          viewer,
          tests: notListed,
        });
        const expectedState = claims.map((claim) => {
          if (proofKinds[claim.kind] !== "journey") return "unproven";
          const state = runStates[claim.head]!;
          if (state === "failed" || (state !== "absent" && claim.checkpoint !== 0)) return "failed";
          return state === "passed" ? "proven" : "unproven";
        });
        expect(reading.claims.map((claim) => claim.state)).toEqual(expectedState);
        const unproven = claims
          .map((_, position) => behaviorOf(position))
          .filter((_, position) => expectedState[position] === "unproven");
        expect(reading.unproven).toEqual(unproven);
        const failure =
          expectedState.includes("failed") ||
          headOutcomes.some((candidate) => candidate.status !== "passed") ||
          extraMoved === 1;
        const outcomeName = failure ? "failure" : unproven.length > 0 ? "unproven" : "proven";
        expect(reading.outcome).toBe(outcomeName);
        expect(reading.exitCode).toBe(proofShowExitCodes[outcomeName]);
        const printed = renderProof(reading, undefined);
        for (const name of unproven) expect(printed).toContain(name);
        if (unproven.length === 0) expect(printed).not.toContain("unproven: ");
      }),
  ),
  "tests-are-one-mapping": property(
    { listed: Schema.Boolean, named: Schema.Boolean, breakProven: Schema.Boolean },
    ({ listed, named, breakProven }) =>
      Effect.sync(() => {
        const diff = diffOf([{ surface: "journeys", added: [mapLine(0, "none")], removed: [] }]);
        const testEvidence: TestEvidence = listed
          ? {
              listed: true,
              of: (behavior) =>
                named && behavior === behaviorOf(0)
                  ? [{ file: "lab/test/sample.test.ts", test: "sorts", breakProven }]
                  : [],
            }
          : notListed;
        const reading = readProof({
          manifest: manifestOf([], [], diff),
          report: reportOf([], []),
          diff,
          diffComplete: true,
          viewer,
          tests: testEvidence,
        });
        const claim = reading.claims[0]!;
        const proven = listed && named && breakProven;
        expect(claim.state).toBe(proven ? "proven" : "unproven");
        expect(reading.outcome).toBe(proven ? "proven" : "unproven");
        if (!listed) expect(claim.why).toContain("tests are not listed in this proof");
        if (listed && named && !breakProven) expect(claim.why).toContain("breaks are not proven");
        if (listed && !named) expect(claim.why).toContain("no test names it");
      }),
  ),
  "bounded-for-any-proof": property(
    { claims: count(400), journeys: count(300), surfaces: count(150), kind: index(3) },
    ({ claims, journeys, surfaces, kind }) =>
      Effect.sync(() => {
        const diff = diffOf([
          {
            surface: "journeys",
            added: Array.from({ length: claims }, (_, position) =>
              mapLine(position, proofKinds[kind]!),
            ),
            removed: [],
          },
          ...Array.from({ length: surfaces }, (_, position) => ({
            surface: `surface-${position}`,
            added: ["+ line"],
            removed: [],
          })),
        ]);
        const names = Array.from({ length: journeys }, (_, position) => `moved-${position}.web`);
        const reading = readProof({
          manifest: manifestOf(
            names.map((name) => item(`${name}.opened`, "passed", "changed", "changed")),
            names,
            diff,
          ),
          report: reportOf(
            names.map((name) => outcome(name, "passed")),
            [],
          ),
          diff,
          diffComplete: true,
          viewer,
          tests: notListed,
        });
        const lines = renderProof(reading, "gate line").split("\n");
        expect(lines.length).toBeLessThanOrEqual(
          proofShowBounds.claims + proofShowBounds.leftOut + 12,
        );
        const unprovenLine = lines.find((line) => line.startsWith("unproven: ")) ?? "";
        const shown = reading.unproven.filter(
          (name) => unprovenLine.includes(`${name},`) || unprovenLine.endsWith(name),
        );
        expect(shown.length).toBe(Math.min(reading.unproven.length, proofShowBounds.unproven));
        if (reading.unproven.length > proofShowBounds.unproven)
          expect(unprovenLine).toContain(
            `and ${reading.unproven.length - proofShowBounds.unproven} more`,
          );
      }),
  ),
});
