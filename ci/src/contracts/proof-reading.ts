import type { GateReport, JourneyOutcome } from "./gate.ts";
import {
  addedCountOf,
  removedCountOf,
  unexpectedChange,
  verdictReason,
  type ContractDiff,
  type EvidenceItem,
  type ProofManifest,
} from "./proof-manifest.ts";

export const proofShowExitCodes = {
  proven: 0,
  failure: 1,
  unproven: 2,
  "no-proof": 3,
  error: 8,
} as const;
export type ProofShowOutcome = keyof typeof proofShowExitCodes;

export const proofShowMeanings: { readonly [Outcome in ProofShowOutcome]: string } = {
  proven:
    "every behavior the change claims is proven by passing evidence in this proof, and nothing moved that the plan expected to stay",
  failure:
    "the proof shows a failure: a claimed behavior's evidence failed, a journey failed on the head, or a tree moved that the plan expected to stay",
  unproven:
    "a behavior the change claims has no proof in this proof; each is named on the unproven line",
  "no-proof":
    "there is no stored proof to show for this commit: it was not stored, cannot be read, or the gate has not finished",
  error: "the tool could not ask: a bad argument, or an error from GitHub or the store",
};

export const proofShowBounds = {
  claims: 20,
  moved: 12,
  surfaces: 12,
  leftOut: 6,
  unproven: 20,
} as const;

export type TestProof = {
  readonly file: string;
  readonly test: string;
  readonly breakProven: boolean;
};

export type TestEvidence =
  | { readonly listed: false }
  | { readonly listed: true; readonly of: (behavior: string) => ReadonlyArray<TestProof> };

export const testEvidenceOf = (_report: GateReport): TestEvidence => ({ listed: false });

export type MapProof =
  | { readonly by: "journeys"; readonly journeys: ReadonlyArray<string> }
  | { readonly by: "blocked"; readonly reason: string }
  | { readonly by: "none" }
  | { readonly by: "other"; readonly text: string };

export type ClaimChange = "added" | "changed" | "removed";

export type ClaimedBehavior = {
  readonly behavior: string;
  readonly kind: string;
  readonly change: ClaimChange;
  readonly map: MapProof;
};

const claimLine = /^- `([^`]+)` \(([^)]+)\): (.*)$/u;

export const mapProofOf = (text: string): MapProof => {
  const journeys = [...text.matchAll(/journey `([^`]+)`/gu)].map((match) => match[1] ?? "");
  if (journeys.length > 0) return { by: "journeys", journeys };
  if (text.startsWith("blocked: "))
    return { by: "blocked", reason: text.slice("blocked: ".length) };
  if (text.trim() === "none") return { by: "none" };
  return { by: "other", text };
};

export const claimsOf = (diff: ContractDiff): ReadonlyArray<ClaimedBehavior> => {
  const surface = diff.surfaces.find((candidate) => candidate.surface === "journeys");
  if (surface === undefined) return [];
  const parse = (lines: ReadonlyArray<string>) =>
    lines.flatMap((line) => {
      const match = claimLine.exec(line);
      return match === null
        ? []
        : [{ behavior: match[1] ?? "", kind: match[2] ?? "", proof: match[3] ?? "" }];
    });
  const added = parse(surface.added);
  const removed = parse(surface.removed);
  const behaviors = [...new Set([...added, ...removed].map((line) => line.behavior))];
  return behaviors.map((behavior) => {
    const now = added.filter((line) => line.behavior === behavior);
    const before = removed.filter((line) => line.behavior === behavior);
    const shown = now[0] ?? before[0]!;
    const proofs = now.map((line) => mapProofOf(line.proof));
    const journeys = [
      ...new Set(proofs.flatMap((proof) => (proof.by === "journeys" ? proof.journeys : []))),
    ];
    const map: MapProof =
      now.length === 0
        ? mapProofOf(shown.proof)
        : journeys.length > 0
          ? { by: "journeys", journeys }
          : (proofs[0] ?? { by: "none" });
    return {
      behavior,
      kind: shown.kind,
      change: now.length === 0 ? "removed" : before.length === 0 ? "added" : "changed",
      map,
    };
  });
};

export type CheckpointProof = {
  readonly checkpoint: string;
  readonly type: EvidenceItem["type"];
  readonly status: EvidenceItem["status"];
  readonly tree: "changed" | "unchanged" | undefined;
  readonly expected: string | undefined;
  readonly unexpected: boolean;
};

export type JourneyProof = {
  readonly journey: string;
  readonly head: JourneyOutcome["status"] | undefined;
  readonly base: JourneyOutcome["status"] | undefined;
  readonly checkpoints: ReadonlyArray<CheckpointProof>;
  readonly passed: boolean;
  readonly failed: boolean;
};

export type ClaimState = "proven" | "failed" | "unproven" | "removed";

export type ClaimReading = ClaimedBehavior & {
  readonly journeys: ReadonlyArray<JourneyProof>;
  readonly tests: ReadonlyArray<TestProof>;
  readonly state: ClaimState;
  readonly why: string;
};

export type MovedJourney = {
  readonly journey: string;
  readonly checkpoints: ReadonlyArray<string>;
  readonly expected: boolean;
};

export type ProofReading = {
  readonly sha: string;
  readonly verdict: ProofManifest["verdict"];
  readonly reason: string | undefined;
  readonly claims: ReadonlyArray<ClaimReading>;
  readonly ranOnHead: number;
  readonly tests:
    | { readonly passed: number; readonly failed: number; readonly files: number }
    | undefined;
  readonly testsListed: boolean;
  readonly failedOnHead: ReadonlyArray<string>;
  readonly moved: ReadonlyArray<MovedJourney>;
  readonly unmoved: number;
  readonly contract: ReadonlyArray<{
    readonly surface: string;
    readonly added: number;
    readonly removed: number;
  }>;
  readonly leftOut: ReadonlyArray<string>;
  readonly viewer: string;
  readonly unproven: ReadonlyArray<string>;
  readonly outcome: ProofShowOutcome;
  readonly exitCode: number;
};

const outcomesOn = (report: GateReport, side: "after" | "before") =>
  new Map(
    (report.journeys ?? [])
      .filter((run) => run.side === side)
      .flatMap((run) => run.outcomes.map((outcome) => [outcome.journey, outcome] as const)),
  );

export const journeyOfItem = (item: string, journeys: ReadonlyArray<string>) =>
  journeys
    .filter((journey) => item.startsWith(`${journey}.`))
    .toSorted((left, right) => right.length - left.length)[0];

const clip = (text: string, limit = 200) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

export const readProof = (input: {
  readonly manifest: ProofManifest;
  readonly report: GateReport;
  readonly diff: ContractDiff;
  readonly diffComplete: boolean;
  readonly viewer: string;
  readonly tests: TestEvidence;
}): ProofReading => {
  const { manifest, report, diff } = input;
  const head = outcomesOn(report, "after");
  const base = outcomesOn(report, "before");
  const known = [
    ...new Set([
      ...head.keys(),
      ...base.keys(),
      ...(manifest.plan?.planned ?? []).map((planned) => planned.journey),
    ]),
  ];
  const itemsOf = new Map<string, Array<EvidenceItem>>();
  for (const item of manifest.evidence) {
    const journey = journeyOfItem(item.id, known);
    if (journey === undefined) continue;
    itemsOf.set(journey, [...(itemsOf.get(journey) ?? []), item]);
  }
  const journeyProof = (journey: string): JourneyProof => {
    const items = itemsOf.get(journey) ?? [];
    const checkpoints = items.map((item) => ({
      checkpoint: item.id.slice(journey.length + 1),
      type: item.type,
      status: item.status,
      tree: item.treeChange,
      expected: item.pair?.expected,
      unexpected: unexpectedChange(item),
    }));
    const headStatus = head.get(journey)?.status;
    const failed =
      headStatus === "failed" ||
      checkpoints.some((checkpoint) => checkpoint.status === "failed" || checkpoint.unexpected);
    return {
      journey,
      head: headStatus,
      base: base.get(journey)?.status,
      checkpoints,
      failed,
      passed:
        !failed &&
        headStatus === "passed" &&
        checkpoints.every((checkpoint) => checkpoint.status === "passed"),
    };
  };
  const claims = claimsOf(diff).map((claim): ClaimReading => {
    const journeys = claim.map.by === "journeys" ? claim.map.journeys.map(journeyProof) : [];
    const tests = input.tests.listed ? input.tests.of(claim.behavior) : [];
    const provenTests = tests.filter((test) => test.breakProven);
    if (claim.change === "removed")
      return { ...claim, journeys, tests, state: "removed", why: "removed from the map" };
    if (journeys.some((journey) => journey.failed))
      return {
        ...claim,
        journeys,
        tests,
        state: "failed",
        why: `its journey ${journeys
          .filter((journey) => journey.failed)
          .map((journey) => journey.journey)
          .join(", ")} failed or moved where the plan expected it to stay`,
      };
    if (journeys.some((journey) => journey.passed) || provenTests.length > 0)
      return { ...claim, journeys, tests, state: "proven", why: "" };
    const testsNote = input.tests.listed
      ? tests.length > 0
        ? "its tests' breaks are not proven"
        : "no test names it"
      : "tests are not listed in this proof";
    const why =
      claim.map.by === "journeys"
        ? `its journey ${claim.map.journeys.join(", ")} did not run in this proof; ${testsNote}`
        : claim.map.by === "blocked"
          ? `claimed, blocked: ${clip(claim.map.reason, 160)}; ${testsNote}`
          : `claimed, no journey; ${testsNote}`;
    return { ...claim, journeys, tests, state: "unproven", why };
  });
  const moved = [...itemsOf.entries()]
    .map(([journey, items]) => {
      const changed = items.filter((item) => item.treeChange === "changed");
      return {
        journey,
        checkpoints: changed.map((item) => item.id.slice(journey.length + 1)),
        expected: changed.every((item) => !unexpectedChange(item)),
      };
    })
    .filter((journey) => journey.checkpoints.length > 0)
    .toSorted(
      (left, right) =>
        Number(left.expected) - Number(right.expected) || left.journey.localeCompare(right.journey),
    );
  const ranOnHead = head.size;
  const failedOnHead = [...head.values()]
    .filter((outcome) => outcome.status !== "passed")
    .map((outcome) => outcome.journey);
  const leftOut: Array<string> = [];
  const notAffected = manifest.plan?.notAffected ?? 0;
  if (notAffected > 0)
    leftOut.push(`${notAffected} journeys not run: the plan found no change that reaches them`);
  for (const status of ["skipped", "not-run", "evidence-missing"] as const) {
    const items = manifest.evidence.filter((item) => item.status === status);
    const first = items[0];
    if (first !== undefined)
      leftOut.push(
        `${items.length} evidence item${items.length === 1 ? "" : "s"} ${status}${first.detail === undefined ? "" : `, e.g. ${first.id}: ${clip(first.detail, 120)}`}`,
      );
  }
  const baseMissing = [...base.values()].filter((outcome) => outcome.status !== "passed");
  if (baseMissing.length > 0)
    leftOut.push(
      `${baseMissing.length} journey${baseMissing.length === 1 ? "" : "s"} failed or did not run on the base, so ${baseMissing.length === 1 ? "its" : "their"} before is missing`,
    );
  if (!input.diffComplete)
    leftOut.push(
      "the full contract diff could not be read, so the claims come from the manifest's bounded copy",
    );
  const unproven = claims
    .filter((claim) => claim.state === "unproven")
    .map((claim) => claim.behavior);
  const outcome: ProofShowOutcome =
    claims.some((claim) => claim.state === "failed") ||
    failedOnHead.length > 0 ||
    moved.some((journey) => !journey.expected)
      ? "failure"
      : unproven.length > 0
        ? "unproven"
        : "proven";
  return {
    sha: manifest.commits.head,
    verdict: manifest.verdict,
    reason: verdictReason(manifest),
    claims,
    ranOnHead,
    tests:
      report.tests === undefined
        ? undefined
        : {
            passed: report.tests.passed,
            failed: report.tests.failed,
            files: report.tests.files.length,
          },
    testsListed: input.tests.listed,
    failedOnHead,
    moved,
    unmoved: Math.max(0, ranOnHead - moved.length),
    contract: diff.surfaces.map((surface) => ({
      surface: surface.surface,
      added: addedCountOf(surface),
      removed: removedCountOf(surface),
    })),
    leftOut,
    viewer: input.viewer,
    unproven,
    outcome,
    exitCode: proofShowExitCodes[outcome],
  };
};

const checkpointWord = (checkpoint: CheckpointProof) =>
  `${checkpoint.checkpoint} ${checkpoint.status}${checkpoint.tree === undefined ? "" : checkpoint.tree === "changed" ? (checkpoint.unexpected ? ", tree changed, NOT expected" : ", tree changed as expected") : ", tree unchanged"}`;

const journeyDetail = (journey: JourneyProof) => {
  const pairs = journey.checkpoints.filter((checkpoint) => checkpoint.type === "screenshot-pair");
  const others = journey.checkpoints.filter((checkpoint) => checkpoint.type !== "screenshot-pair");
  return `journey ${journey.journey}: head ${journey.head ?? "not run"}, base ${journey.base ?? "not run"}${
    pairs.length === 0
      ? ""
      : `; ${pairs
          .slice(0, 6)
          .map(checkpointWord)
          .join("; ")}${pairs.length > 6 ? `; and ${pairs.length - 6} more checkpoints` : ""}`
  }${others.length === 0 ? "" : `; ${others.map((other) => `${other.type} ${other.status}`).join(", ")}`}`;
};

const provenSummary = (claim: ClaimReading) => {
  const passed = claim.journeys.filter((journey) => journey.passed);
  const pairs = passed.flatMap((journey) =>
    journey.checkpoints.filter((checkpoint) => checkpoint.type === "screenshot-pair"),
  );
  const moved = pairs.filter((checkpoint) => checkpoint.tree === "changed");
  const tests = claim.tests.filter((test) => test.breakProven);
  return [
    ...(passed.length === 0
      ? []
      : [
          `journey ${passed.map((journey) => journey.journey).join(", ")} passed on the head${pairs.length === 0 ? "" : `, ${pairs.length} checkpoint${pairs.length === 1 ? "" : "s"}`}${moved.length === 0 ? (pairs.length === 0 ? "" : ", trees unchanged") : `, tree changed as expected at ${moved.map((checkpoint) => checkpoint.checkpoint).join(", ")}`}`,
        ]),
    ...(tests.length === 0
      ? []
      : [`test ${tests.map((test) => `${test.file} › ${test.test}`).join(", ")}, break proven`]),
  ].join("; ");
};

const stateMark: { readonly [State in ClaimState]: string } = {
  proven: "✓",
  failed: "✗",
  unproven: "?",
  removed: "−",
};

export const renderProof = (reading: ProofReading, verdictHeadline: string | undefined) => {
  const lines = [
    `proof ${reading.verdict.toUpperCase()} for ${reading.sha.slice(0, 10)}${reading.reason === undefined ? "" : `: ${reading.reason}`}`,
  ];
  if (verdictHeadline !== undefined) lines.push(`  gate: ${verdictHeadline}`);
  const order: ReadonlyArray<ClaimState> = ["failed", "unproven", "proven"];
  const claimed = reading.claims
    .filter((claim) => claim.state !== "removed")
    .toSorted((left, right) => order.indexOf(left.state) - order.indexOf(right.state));
  const removed = reading.claims.filter((claim) => claim.state === "removed");
  const tally = order
    .map((state) => [state, claimed.filter((claim) => claim.state === state).length] as const)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${count} ${state}`)
    .join(", ");
  lines.push(
    claimed.length === 0
      ? "claims: the change adds or changes no behavior in the map"
      : `claims ${claimed.length} behavior${claimed.length === 1 ? "" : "s"} (${tally}):`,
  );
  for (const claim of claimed.slice(0, proofShowBounds.claims)) {
    const summary = claim.state === "proven" ? provenSummary(claim) : claim.why;
    lines.push(
      `  ${stateMark[claim.state]} ${claim.behavior} (${claim.kind}, ${claim.change})${summary === "" ? "" : `: ${summary}`}`,
    );
    if (claim.state === "failed")
      for (const journey of claim.journeys) lines.push(`      ${journeyDetail(journey)}`);
  }
  if (claimed.length > proofShowBounds.claims)
    lines.push(
      `  … and ${claimed.length - proofShowBounds.claims} more claimed behaviors (--json)`,
    );
  if (removed.length > 0)
    lines.push(
      `  − removed from the map: ${removed
        .slice(0, 6)
        .map((claim) => claim.behavior)
        .join(", ")}${removed.length > 6 ? `, and ${removed.length - 6} more` : ""}`,
    );
  const moved = reading.moved;
  lines.push(
    `also ran: ${reading.ranOnHead} journeys on the head${reading.failedOnHead.length === 0 ? "" : `, ${reading.failedOnHead.length} not passing (${reading.failedOnHead.slice(0, 4).join(", ")}${reading.failedOnHead.length > 4 ? ", …" : ""})`}; ${
      moved.length === 0
        ? "no tree moved"
        : `moved: ${moved
            .slice(0, proofShowBounds.moved)
            .map(
              (journey) =>
                `${journey.journey} (${journey.checkpoints.slice(0, 3).join(", ")}${journey.checkpoints.length > 3 ? ", …" : ""}${journey.expected ? "" : ", NOT expected"})`,
            )
            .join(
              ", ",
            )}${moved.length > proofShowBounds.moved ? `, and ${moved.length - proofShowBounds.moved} more` : ""}`
    }; ${reading.unmoved} unchanged`,
  );
  if (reading.tests !== undefined)
    lines.push(
      `tests: ${reading.tests.passed} passed, ${reading.tests.failed} failed in ${reading.tests.files} files${reading.testsListed ? "" : "; this proof does not say which behavior each verifies"}`,
    );
  const surfaces = reading.contract.filter((surface) => surface.added + surface.removed > 0);
  lines.push(
    surfaces.length === 0
      ? "contract: no surface changed"
      : `contract: ${surfaces
          .slice(0, proofShowBounds.surfaces)
          .map((surface) => `${surface.surface} +${surface.added} −${surface.removed}`)
          .join(
            ", ",
          )}${surfaces.length > proofShowBounds.surfaces ? `, and ${surfaces.length - proofShowBounds.surfaces} more surfaces (+${surfaces.slice(proofShowBounds.surfaces).reduce((sum, surface) => sum + surface.added, 0)} −${surfaces.slice(proofShowBounds.surfaces).reduce((sum, surface) => sum + surface.removed, 0)})` : ""}`,
  );
  for (const reason of reading.leftOut.slice(0, proofShowBounds.leftOut))
    lines.push(`left out: ${reason}`);
  if (reading.unproven.length > 0)
    lines.push(
      `unproven: ${reading.unproven.slice(0, proofShowBounds.unproven).join(", ")}${reading.unproven.length > proofShowBounds.unproven ? `, and ${reading.unproven.length - proofShowBounds.unproven} more (--json lists every one)` : ""}`,
    );
  lines.push(`page: ${reading.viewer}`);
  return lines.join("\n");
};
