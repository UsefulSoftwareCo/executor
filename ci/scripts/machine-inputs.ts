import { appendFileSync } from "node:fs";
import { machineInputKeys, recordMachineInputs } from "../src/implementation/machine-inputs.ts";

const emit = (lines: ReadonlyArray<string>) => {
  if (process.env.GITHUB_OUTPUT !== undefined)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
};

if (process.argv[2] === "--record") {
  recordMachineInputs(process.argv[3] ?? "machine-inputs.json");
} else {
  emit(Object.entries(machineInputKeys()).map(([name, key]) => `${name}=${key}`));
}
