import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  changed,
  deployAnswers,
  installed,
  nothingDeployed,
  refusals,
  unknown,
} from "../testing/deploy-answers.ts";
import declarations from "./deploy-answers.verifies.ts";

const DeployTool = Schema.Literals(["apps.deploy", "appManagement.deploy"]);
const Refusal = Schema.Literals(["failed build", "refused input", "build out of memory"]);
const Unknown = Schema.Literals([
  "no answer",
  "no result from the runtime",
  "failed migration",
  "failed storage",
  "server error",
]);

const certain = {
  recovery: { action: expect.stringContaining(nothingDeployed) },
};
const uncertain = {
  mayHaveWritten: true,
  recovery: {
    action: expect.stringContaining("Do not automatically repeat"),
    instructions: expect.stringContaining("may have changed data"),
  },
};

tests(declarations, {
  "a-refused-deploy-changed-nothing": property(
    { tool: DeployTool, refusal: Refusal },
    ({ tool, refusal }, { setup: failedCall }) =>
      Effect.gen(function* () {
        const refused = yield* failedCall(tool, installed, refusals[refusal]);
        expect(refused).toMatchObject(certain);
        expect(refused).not.toHaveProperty("mayHaveWritten", true);
        for (const place of ["path", "body"]) {
          const named = yield* failedCall(tool, installed, refusals["refused input"], {
            [place]: { app: "app_unfinished" },
          });
          expect(named).toMatchObject({
            recovery: { instructions: expect.stringContaining("to app app_unfinished again") },
          });
        }
        expect(yield* failedCall(tool, changed, refusals[refusal])).toMatchObject(uncertain);
        expect(yield* failedCall("apps.remove", installed, refusals[refusal])).toMatchObject(
          uncertain,
        );
      }),
    { runs: 12, setup: deployAnswers },
  ),
  "an-unanswered-deploy-stays-unknown": property(
    { tool: DeployTool, outcome: Unknown },
    ({ tool, outcome }, { setup: failedCall }) =>
      Effect.gen(function* () {
        expect(yield* failedCall(tool, installed, unknown[outcome])).toMatchObject(uncertain);
      }),
    { runs: 16, setup: deployAnswers },
  ),
});
