import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { journeys } from "../../journeys/src/journeys/index.ts";
import { manifestBoundOf, outputLimits } from "../src/contracts/output-limits.ts";
import { proofCommentBounds } from "../src/implementation/proof-comment.ts";
import { summaryBudgetBytes } from "../src/implementation/gate/report.ts";
import { worstCaseManifest, worstCaseOutputs } from "../src/implementation/output-sizes.ts";
import declarations from "./output-limits.verifies.ts";

tests(declarations, {
  "outputs-within-limits-for-the-worst-report": property(
    {
      share: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
      offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
    },
    ({ share, offset }) =>
      Effect.sync(() => {
        const count = Math.max(1, Math.round((journeys.length * share) / 20));
        const chosen = Array.from(
          { length: count },
          (_, index) => journeys[(offset + index) % journeys.length]!,
        );
        const subset = [...new Map(chosen.map((journey) => [journey.id, journey])).values()];
        const manifest = worstCaseManifest(subset);
        const outputs = worstCaseOutputs(subset);
        for (const output of outputs) expect(output.size).toBeLessThanOrEqual(output.limit);
        const size = (name: string) => outputs.find((output) => output.output === name)!.size;
        expect(size(outputLimits.manifestBytes.output)).toBeLessThanOrEqual(
          manifestBoundOf({
            evidenceItems: manifest.evidence.length,
            features: manifest.features.length,
          }),
        );
        expect(size(outputLimits.commentCharacters.output)).toBeLessThanOrEqual(
          proofCommentBounds.characters,
        );
        expect(size(outputLimits.jobSummaryBytes.output)).toBeLessThanOrEqual(summaryBudgetBytes);
      }),
    { runs: 20 },
  ),
});
