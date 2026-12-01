import { scenarios } from "../../e2e/test-plan.ts";
import { isReleasedFlavour, releasedKeys } from "./released-selection.ts";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const [selection = ""] = process.argv.slice(2);
const plan = scenarios as Record<string, { readonly title: string } | undefined>;
const titlesOf = (keys: ReadonlyArray<string>) =>
  keys.map((key) => {
    const scenario = plan[key];
    if (scenario === undefined) {
      process.stderr.write(`No scenario named ${key} in e2e/test-plan.ts\n`);
      process.exit(2);
    }
    return escape(scenario.title);
  });
if (selection.startsWith("released:")) {
  const flavour = selection.slice("released:".length);
  if (!isReleasedFlavour(flavour)) {
    process.stderr.write(`No released flavour named ${flavour}\n`);
    process.exit(2);
  }
  process.stdout.write(titlesOf(releasedKeys(flavour, Object.keys(plan))).join("|"));
} else if (!selection.startsWith("keys=")) {
  process.stdout.write(selection);
} else {
  const keys = selection
    .slice("keys=".length)
    .split(",")
    .filter((key) => key !== "");
  process.stdout.write(titlesOf(keys).join("|"));
}
