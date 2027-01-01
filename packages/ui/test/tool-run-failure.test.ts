import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppId, ToolCallFailed, ToolName, VersionId } from "@executor-js/sdk";
import { Effect, Schema } from "effect";
import { toolRunAdvice, unknownChange } from "../src/contracts/tool-run-failure.ts";
import declarations from "./tool-run-failure.verifies.ts";

const identity = {
  app: AppId.make("app_notes"),
  version: VersionId.make("dpl_notes"),
  tool: ToolName.make("notes"),
  reason: "The notebook is closed today.",
};

const reports = ["may have written", "not sent", "not started", "restarted", "neither"] as const;
const stopped = {
  "not started": { tag: "NotStarted", message: "The call did not run." },
  restarted: { tag: "AppHostRestarted", message: "The app host restarted." },
} as const;

tests(declarations, {
  "keeps-change-warning": property(
    {
      readOnly: Schema.Boolean,
      report: Schema.Literals(reports),
    },
    ({ readOnly, report }, context) =>
      Effect.sync(() => {
        context.reached(`${readOnly ? "read" : "write"}: ${report}`);
        const failure = new ToolCallFailed({
          ...identity,
          ...(report === "may have written" ? { mayHaveWritten: true } : {}),
          ...(report === "not sent" ? { notSent: true } : {}),
          ...(report === "not started" || report === "restarted"
            ? { stopped: { ...stopped[report], action: "See the message.", retryable: false } }
            : {}),
        });
        const advice = toolRunAdvice(failure, readOnly);
        if (report === "may have written") expect(advice).toContain("Do not automatically repeat");
        else if (readOnly || report === "not sent" || report === "not started") {
          expect(advice).toBe(failure.recovery.action);
          expect(advice).not.toContain("made changes");
        } else expect(advice).toBe(unknownChange);
      }),
    {
      seed: 20261229,
      runs: 120,
      mustReach: ["read", "write"].flatMap((kind) => reports.map((report) => `${kind}: ${report}`)),
    },
  ),
});
