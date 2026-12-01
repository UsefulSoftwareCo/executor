import { createHash } from "node:crypto";
import type { Target } from "./report-model.ts";
import { scenariosForSuite, type CloudMode } from "./test-plan.ts";

export const scheduledDigestVariable = "E2E_SCHEDULED_DIGEST";

export const scheduledDigest = (
  target: typeof Target.Type,
  suite: "all" | "hosted",
  cloudMode: CloudMode,
  filter: string,
) => {
  const selected = new RegExp(filter);
  const titles = scenariosForSuite(suite, cloudMode)
    .filter(
      (scenario) =>
        scenario.targets[target].status === "scheduled" && selected.test(scenario.title),
    )
    .map((scenario) => scenario.title)
    .sort();
  return `${titles.length}:${createHash("sha256").update(titles.join("\n")).digest("hex")}`;
};

export const checkScheduledDigest = (
  given: string | undefined,
  target: typeof Target.Type,
  suite: "all" | "hosted",
  cloudMode: CloudMode,
  filter: string,
) => {
  if (given === undefined) return;
  const own = scheduledDigest(target, suite, cloudMode, filter);
  if (own === given) return;
  throw new Error(
    `The run scheduled ${given.split(":")[0]} ${target} scenarios, but this test process's plan schedules ${own.split(":")[0]}. ` +
      "A plan entry reads an environment variable that e2e/sdk/suite.ts does not pass to the test process; pass it there.",
  );
};
