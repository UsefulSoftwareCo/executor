import { writeFileSync } from "node:fs";
import { generateFrameworkReference } from "../../../../packages/apps/scripts/reference.mjs";

const output = process.argv[2];
if (output === undefined) throw new Error("Usage: framework-reference.ts <output file>");
writeFileSync(output, JSON.stringify(await generateFrameworkReference()));
