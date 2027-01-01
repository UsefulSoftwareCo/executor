import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { deploysInOneAnswer, reportedDeploy } from "../testing/deployed-format.ts";
import declarations from "./deployed-format.verifies.ts";

const sentences = {
  v1: "This app's format is v1 (apps 0.0.1).",
  v2: "This app's format is v2 (apps 2).",
};
const Via = Schema.Literals(["execute", "call"]);
const deploys = Schema.Array(
  Schema.Struct({
    app: Schema.Literals(["manager", "executor"]),
    tool: Schema.Literals(["apps.deploy", "appManagement.deploy"]),
    format: Schema.Literals(["v1", "v2"]),
    toolError: Schema.Boolean,
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(6));

tests(declarations, {
  "each-deploy-has-its-own-format": property(
    {
      deploys,
      via: Via,
      approval: Schema.Literals(["none", "automatic", "resume"]),
      hinted: Schema.Boolean,
    },
    ({ deploys, via, approval, hinted }) =>
      Effect.gen(function* () {
        const calls = yield* deploysInOneAnswer(deploys, via, approval, hinted);
        expect(calls).toEqual(
          deploys.map(({ app, format, toolError }) =>
            toolError
              ? { outcome: "failure" }
              : {
                  outcome: "success",
                  ...(app === "manager" ? { deployedFormat: sentences[format] } : {}),
                },
          ),
        );
      }),
    { runs: 60 },
  ),
  "only-a-finished-deploy-names-a-format": property(
    {
      outcome: Schema.Literals([
        "success",
        "failure",
        "interrupted",
        "awaiting-approval",
        "running",
      ]),
    },
    ({ outcome }) =>
      Effect.sync(() => {
        const call = reportedDeploy(outcome);
        if (outcome === "success") expect(call).toHaveProperty("deployedFormat", "v1");
        else expect(call).not.toHaveProperty("deployedFormat");
      }),
    { runs: 20 },
  ),
});
