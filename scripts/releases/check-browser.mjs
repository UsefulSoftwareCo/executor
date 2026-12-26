import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { join, sep } from "node:path";

const root = realpathSync(process.argv[2]);
const installed = createRequire(join(root, "runtime", "check.mjs"));
if (!installed.resolve("playwright-core").startsWith(root + sep))
  throw new Error("Missing installed playwright-core");
if (!installed("playwright-core").chromium.launchPersistentContext)
  throw new Error("Missing browser driver");
console.log("Installed Playwright passed");
