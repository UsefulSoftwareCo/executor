import { readFileSync } from "node:fs";
import { portsToMerge, readPorts } from "../src/contracts/public-ports.ts";

const [recorded = "", open = ""] = process.argv.slice(2).map((file) => readFileSync(file, "utf8"));

for (const { number, head, candidates } of portsToMerge(readPorts(recorded), readPorts(open)))
  console.log([number, head, ...candidates].join(" "));
