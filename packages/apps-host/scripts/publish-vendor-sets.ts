import { publishVendorSets } from "../src/node/vendor-sets.ts";

const directory = process.argv[2];
if (directory === undefined) {
  console.error(
    "usage: node --import=./packages/apps-host/scripts/esbuild-in-node.mjs packages/apps-host/scripts/publish-vendor-sets.ts <output directory>",
  );
  process.exit(2);
}
const registry = process.env.EXECUTOR_VENDOR_REGISTRY;
console.log(
  JSON.stringify(await publishVendorSets(directory, registry === undefined ? {} : { registry })),
);
