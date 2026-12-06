import { spawnSync } from "node:child_process";
import {
  admissionMachineCpus,
  admissionMachineMemoryMb,
  admissionMemoryReserveMb,
} from "../../contracts/gate-paths.ts";
import type { AdmissionCell } from "../../contracts/admission.ts";
import { unitMemoryOf, unitParallelism, type UnitShape } from "./plan.ts";

const gb = (mb: number) => Math.round(mb / 1024);

export const insideGitWorkTree = (directory: string) =>
  spawnSync("git", ["-C", directory, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
  }).stdout.trim() === "true";

export type HandRun =
  | { readonly refused: string }
  | {
      readonly refused?: undefined;
      readonly parallel: number;
      readonly memory: ReturnType<typeof unitMemoryOf>;
      readonly line: string | undefined;
    };

export const handRunOf = (input: {
  readonly sizedToThisMachine: boolean;
  readonly inGithubActions: boolean;
  readonly machineMb: number;
  readonly cpus: number;
  readonly unit: UnitShape;
  readonly cell: AdmissionCell;
  readonly cellIndex: number;
  readonly evidence: { readonly out: string; readonly insideCheckout: boolean };
}): HandRun => {
  if (input.unit.kind === "journeys" && input.evidence.insideCheckout)
    return {
      refused: `--out ${input.evidence.out} is inside a git checkout, and a journey run refuses to write its evidence inside one. Nothing ran. Pass --out with a directory outside any checkout, for example --out /tmp/admission.`,
    };
  if (!input.sizedToThisMachine)
    return {
      parallel: unitParallelism(input.unit, input.cell, input.cpus),
      memory: unitMemoryOf(input.unit, input.cell, input.cpus),
      line: undefined,
    };
  if (input.inGithubActions)
    return {
      refused:
        "--sized-to-this-machine is for running a unit by hand on a smaller machine; the gate's own jobs always run units as they were planned, for the gate's machine.",
    };
  const memory = unitMemoryOf(input.unit, input.cell, input.cpus, input.machineMb);
  if (memory !== undefined && memory.runsAtOnce === 0)
    return {
      refused: `one run of ${input.unit.file} in cell ${input.cellIndex} needs about ${gb(memory.shareMb)} GB, and this machine has ${gb(input.machineMb)} GB, of which ${gb(admissionMemoryReserveMb)} GB is kept back. Nothing ran; use a larger machine or fewer members.`,
    };
  const parallel = unitParallelism(input.unit, input.cell, input.cpus, input.machineMb);
  return {
    parallel,
    memory,
    line: `gate admission: a hand-run sized to this machine, ${gb(input.machineMb)} GB and ${input.cpus} CPUs: ${parallel} run${parallel === 1 ? "" : "s"} at once${memory === undefined ? "" : `, ${gb(memory.shareMb)} GB each`}. The gate plans its units for a ${gb(admissionMachineMemoryMb)} GB machine with ${admissionMachineCpus} CPUs, so this run shows whether the unit passes, not how long it takes the gate, and nothing it does is recorded.`,
  };
};
