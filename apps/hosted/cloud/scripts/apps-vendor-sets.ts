import { publishVendorSets } from "../../../../packages/apps-host/src/node/vendor-sets.ts";

const directory = process.argv[2];
if (directory === undefined) {
  console.error(
    "usage: EXECUTOR_APPS_PLATFORM=true node --import=./scripts/apps-platform-loader.mjs scripts/apps-vendor-sets.ts <output directory>",
  );
  process.exit(2);
}
console.log(JSON.stringify(await publishVendorSets(directory)));
