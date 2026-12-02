import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { starvedCpus, starvedSpinners, starvedTimeScale } from "../ci/src/contracts/admission.ts";

const starve = fileURLToPath(new URL("./starve.ts", import.meta.url));
const isRoot = () => process.getuid?.() === 0;
const asRoot = (args: ReadonlyArray<string>) =>
  isRoot() ? [...args] : ["sudo", "-n", "-E", "env", `PATH=${process.env.PATH ?? ""}`, ...args];

export const starvedSliceName = (label: string) =>
  `labstarve${label.replace(/[^a-z0-9]/giu, "")}.slice`;

export const starvedCommand = (input: {
  readonly slice: string;
  readonly holds?: string;
  readonly command: ReadonlyArray<string>;
}): ReadonlyArray<string> => [
  ...asRoot(["systemd-run", "--scope", "--quiet", `--slice=${input.slice}`, "--"]),
  ...(isRoot()
    ? []
    : [
        "setpriv",
        `--reuid=${process.getuid?.() ?? 0}`,
        `--regid=${process.getgid?.() ?? 0}`,
        "--init-groups",
        "--",
      ]),
  process.execPath,
  starve,
  "--slice",
  input.slice,
  "--cpus",
  String(starvedCpus),
  "--spinners",
  String(starvedSpinners),
  "--time-scale",
  String(starvedTimeScale),
  ...(input.holds === undefined ? [] : ["--holds", input.holds]),
  "--",
  ...input.command,
];

export const stopStarved = (slice: string) => {
  const [command, ...args] = asRoot(["systemctl", "stop", slice]);
  spawnSync(command!, args, { stdio: "ignore" });
};

export const setStarvedQuota = (slice: string, quota: string) => {
  const [command, ...args] = asRoot([
    "systemctl",
    "set-property",
    "--runtime",
    slice,
    `CPUQuota=${quota}`,
  ]);
  const result = spawnSync(command!, args, { stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0)
    throw new Error(
      `starve: could not set CPUQuota=${quota} on ${slice} (exit ${result.status}); a starved cell needs root, directly or through passwordless sudo`,
    );
};
