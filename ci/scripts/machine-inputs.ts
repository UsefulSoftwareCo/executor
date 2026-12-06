import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  baseImagesKey,
  baseOnlyImages,
  machineInputKeys,
  recordMachineInputs,
} from "../src/implementation/machine-inputs.ts";

const root = join(import.meta.dirname, "..", "..");
const dockerfile = "apps/hosted/self-host/Dockerfile";

const emit = (lines: ReadonlyArray<string>) => {
  if (process.env.GITHUB_OUTPUT !== undefined)
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
};

const git = (args: ReadonlyArray<string>) => {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 2 ** 28 });
  return result.status === 0 ? result.stdout.trim() : undefined;
};

const baseImages = (planFile: string) => {
  const plan = JSON.parse(readFileSync(planFile, "utf8")) as {
    readonly commits: { readonly base: string };
    readonly journeys: {
      readonly sides?: ReadonlyArray<string>;
      readonly overlays: ReadonlyArray<string>;
    };
  };
  if (plan.journeys.sides !== undefined && !plan.journeys.sides.includes("before")) return [];
  const base = plan.commits.base;
  const baseDockerfile = git(["show", `${base}:${dockerfile}`]);
  if (baseDockerfile === undefined) return [];
  const touched = new Set(
    plan.journeys.overlays.flatMap(
      (overlay) =>
        git(["diff-tree", "--no-commit-id", "--name-only", "-r", overlay])?.split("\n") ?? [],
    ),
  );
  return baseOnlyImages({
    baseDockerfile: `${baseDockerfile}\n`,
    headDockerfile: readFileSync(join(root, dockerfile), "utf8"),
    sameFiles: (paths) =>
      paths.every(
        (path) =>
          git(["rev-parse", `${base}:${path}`]) === git(["rev-parse", `HEAD:${path}`]) &&
          ![...touched].some((file) => file === path || file.startsWith(`${path}/`)),
      ),
  });
};

if (process.argv[2] === "--record") {
  recordMachineInputs(process.argv[3] ?? "machine-inputs.json");
} else if (process.argv[2] === "--base-images") {
  const images = baseImages(process.argv[3] ?? "plan.json");
  emit([`base_images=${images.join(" ")}`, `base_images_key=${baseImagesKey(images)}`]);
} else {
  emit(Object.entries(machineInputKeys()).map(([name, key]) => `${name}=${key}`));
}
