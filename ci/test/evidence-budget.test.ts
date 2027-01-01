import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  evidenceOmissions,
  type EvidenceCandidate,
} from "../src/implementation/gate/evidence-budget.ts";
import declarations from "./evidence-budget.verifies.ts";

const Kind = Schema.Literals(["screenshot", "video", "trace", "transcript"]);

tests(declarations, {
  "bundle-fits-its-budget-least-useful-first": property(
    {
      files: Schema.Array(
        Schema.Struct({
          journey: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
          kind: Kind,
          bytes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60_000 })),
          quiet: Schema.Boolean,
        }),
      ).check(Schema.isBetweenLength(0, 120)),
      budget: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_000_000 })),
    },
    ({ files, budget }) =>
      Effect.sync(() => {
        const fileLimit = 50_000;
        const candidates: ReadonlyArray<EvidenceCandidate> = files.map((file, index) => ({
          id: `item-${index}`,
          journey: `journey-${file.journey}`,
          kind: file.kind,
          bytes: file.bytes,
          quiet: file.quiet,
          keptIn: `artifact-${file.journey}`,
        }));
        const omissions = evidenceOmissions({
          candidates,
          budgetBytes: budget,
          fileLimitBytes: fileLimit,
        });
        const left = new Set(omissions.map((omission) => omission.id));
        for (const omission of omissions) {
          expect(omission.reason).not.toBe("");
          expect(omission.keptIn).toMatch(/^artifact-/u);
        }
        const kept = candidates.filter((candidate) => !left.has(candidate.id));
        for (const candidate of kept) expect(candidate.bytes).toBeLessThanOrEqual(fileLimit);
        const fixed = candidates
          .filter(
            (candidate) =>
              candidate.bytes <= fileLimit &&
              (candidate.kind === "transcript" ||
                (candidate.kind === "screenshot" && !candidate.quiet)),
          )
          .reduce((sum, candidate) => sum + candidate.bytes, 0);
        const keptBytes = kept.reduce((sum, candidate) => sum + candidate.bytes, 0);
        if (fixed <= budget) expect(keptBytes).toBeLessThanOrEqual(budget);
        const omittable = (candidate: EvidenceCandidate) =>
          candidate.bytes > 0 && candidate.bytes <= fileLimit;
        for (const candidate of candidates)
          if (candidate.bytes === 0) expect(left.has(candidate.id)).toBe(false);
        const allLeft = (match: (candidate: EvidenceCandidate) => boolean) =>
          candidates
            .filter((candidate) => match(candidate) && omittable(candidate))
            .every((candidate) => left.has(candidate.id));
        const anyLeft = (match: (candidate: EvidenceCandidate) => boolean) =>
          candidates.some(
            (candidate) => match(candidate) && omittable(candidate) && left.has(candidate.id),
          );
        const quietTraceOrVideo = (candidate: EvidenceCandidate) =>
          candidate.quiet && (candidate.kind === "trace" || candidate.kind === "video");
        if (anyLeft((candidate) => !candidate.quiet && candidate.kind === "trace"))
          expect(allLeft(quietTraceOrVideo)).toBe(true);
        if (anyLeft((candidate) => !candidate.quiet && candidate.kind === "video"))
          expect(
            allLeft((candidate) => candidate.kind === "trace" || quietTraceOrVideo(candidate)),
          ).toBe(true);
        if (anyLeft((candidate) => candidate.kind === "screenshot"))
          expect(
            allLeft((candidate) => candidate.kind === "trace" || candidate.kind === "video"),
          ).toBe(true);
        for (const candidate of candidates)
          if (
            omittable(candidate) &&
            (candidate.kind === "transcript" ||
              (candidate.kind === "screenshot" && !candidate.quiet))
          )
            expect(left.has(candidate.id)).toBe(false);
        const byBudget = omissions
          .map((omission) => candidates.find((entry) => entry.id === omission.id)!)
          .filter(omittable);
        if (byBudget.length > 0)
          expect(
            keptBytes + Math.max(...byBudget.map((candidate) => candidate.bytes)),
          ).toBeGreaterThan(budget);
      }),
  ),
});
