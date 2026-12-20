import { existsSync, readFileSync } from "node:fs";
import { suiteImages } from "../../lab/src/contracts/images.ts";
import { pins } from "../src/implementation/targets.ts";
import {
  dockerfileReferences,
  imageReferenceProblems,
  releaseDockerfiles,
  releaseImageWorkflows,
  workflowImageReferences,
  type ImageReference,
} from "../src/contracts/release-images.ts";

const missing: Array<string> = [];
const read = (path: string) => {
  if (existsSync(path)) return readFileSync(path, "utf8");
  missing.push(path);
  return "";
};

const references: ReadonlyArray<ImageReference> = [
  ...Object.entries(pins)
    .filter(([name]) => name.endsWith("Image"))
    .map(([name, reference]) => ({
      where: `ci/src/implementation/targets.ts pins.${name}`,
      reference,
    })),
  ...releaseDockerfiles.flatMap((path) => dockerfileReferences(path, read(path))),
  ...releaseImageWorkflows.flatMap((path) => workflowImageReferences(path, read(path))),
  ...suiteImages.map((reference) => ({
    where: "lab/src/contracts/images.ts: suiteImages",
    reference,
  })),
];

const problems = [
  ...missing.map((path) => `${path} is read by the release build and is missing`),
  ...imageReferenceProblems(references),
];
if (problems.length > 0) {
  console.error(
    `An image the release build runs or builds from is not named by digest:\n  ${problems.join("\n  ")}`,
  );
  process.exit(1);
}
console.log(
  `${references.length} image references the release build and the gate read, each named by digest`,
);
