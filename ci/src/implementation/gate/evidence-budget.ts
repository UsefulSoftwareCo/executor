export type EvidenceKind = "screenshot" | "video" | "trace" | "transcript";

export type EvidenceCandidate = {
  readonly id: string;
  readonly journey: string;
  readonly kind: EvidenceKind;
  readonly bytes: number;
  readonly quiet: boolean;
  readonly keptIn: string;
};

export type EvidenceOmission = {
  readonly id: string;
  readonly reason: string;
  readonly keptIn: string;
};

const steps: ReadonlyArray<{
  readonly kinds: ReadonlyArray<EvidenceKind>;
  readonly quiet: boolean;
  readonly reason: string;
}> = [
  {
    kinds: ["trace"],
    quiet: true,
    reason:
      "the journey passed and nothing in it changed, and the run's evidence was past the bundle's budget",
  },
  {
    kinds: ["video"],
    quiet: true,
    reason:
      "the journey passed and nothing in it changed, and the run's evidence was past the bundle's budget",
  },
  {
    kinds: ["trace"],
    quiet: false,
    reason:
      "the run's evidence was past the bundle's budget even without the traces and videos of journeys that passed unchanged, so the largest traces were left out last",
  },
  {
    kinds: ["video"],
    quiet: false,
    reason:
      "the run's evidence was past the bundle's budget even without every trace, so the largest videos were left out last",
  },
  {
    kinds: ["screenshot"],
    quiet: true,
    reason:
      "the run's evidence was past the bundle's budget even without every trace and video, so the screenshots of journeys that passed unchanged were left out",
  },
];

export const evidenceOmissions = (input: {
  readonly candidates: ReadonlyArray<EvidenceCandidate>;
  readonly budgetBytes: number;
  readonly fileLimitBytes: number;
}): ReadonlyArray<EvidenceOmission> => {
  const omitted = new Map<string, EvidenceOmission>();
  for (const candidate of input.candidates)
    if (candidate.bytes > input.fileLimitBytes)
      omitted.set(candidate.id, {
        id: candidate.id,
        reason: `it is ${candidate.bytes} bytes, more than a bundle file may hold (${input.fileLimitBytes})`,
        keptIn: candidate.keptIn,
      });
  let total = input.candidates
    .filter((candidate) => !omitted.has(candidate.id))
    .reduce((sum, candidate) => sum + candidate.bytes, 0);
  for (const step of steps) {
    if (total <= input.budgetBytes) break;
    const chosen = input.candidates
      .filter(
        (candidate) =>
          !omitted.has(candidate.id) &&
          candidate.bytes > 0 &&
          step.kinds.includes(candidate.kind) &&
          candidate.quiet === step.quiet,
      )
      .toSorted((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id));
    for (const candidate of chosen) {
      if (total <= input.budgetBytes) break;
      omitted.set(candidate.id, {
        id: candidate.id,
        reason: step.reason,
        keptIn: candidate.keptIn,
      });
      total -= candidate.bytes;
    }
  }
  return [...omitted.values()];
};
