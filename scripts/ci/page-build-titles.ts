import { sandboxedPageBuildScenarios } from "../../e2e/sandboxed-page-builds.ts";
import { scenarios } from "../../e2e/test-plan.ts";

const target = process.argv[2];
if (target !== "local" && target !== "self-host")
  throw new Error("Name a target: local or self-host.");
const escaped = sandboxedPageBuildScenarios[target].map((key) =>
  scenarios[key].title.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
);
console.log(`^(?:${escaped.join("|")})$`);
