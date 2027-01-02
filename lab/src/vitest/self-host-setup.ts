import { resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import type { TestProject } from "vitest/node";
import { repositoryRoot } from "../implementation/call-site.ts";
import { packForRegistry } from "../implementation/npm-registry.ts";
import {
  buildSelfHostImage,
  removeLeftRunImages,
  removeRunImage,
} from "../implementation/self-host.ts";
import { resultsDirectory } from "../contracts/run.ts";
import { hostedTestsImages, runImageLabels, runImageName } from "../contracts/run-image.ts";

export const hostedSelfHostImageVariable = "LAB_HOSTED_SELF_HOST_IMAGE";

export default async function setup(project: TestProject) {
  const registry = resolve(repositoryRoot, resultsDirectory, "hosted", "npm-registry");
  await Effect.runPromise(
    packForRegistry({ from: resolve(repositoryRoot, "packages/apps/dist"), out: registry }).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );
  const shared = process.env[hostedSelfHostImageVariable];
  if (shared !== undefined && shared !== "") {
    project.provide("labHosted", { product: "self-host", image: shared, registry });
    return;
  }
  const left = await Effect.runPromise(
    removeLeftRunImages(hostedTestsImages).pipe(Effect.provide(NodeServices.layer)),
  );
  for (const name of left)
    process.stdout.write(`lab: removed ${name}, left behind by a run that was killed.\n`);
  const image = runImageName(hostedTestsImages, Date.now());
  const built = await Effect.runPromise(
    buildSelfHostImage({
      checkout: repositoryRoot,
      logFile: resolve(repositoryRoot, resultsDirectory, "hosted", "self-host-image.log"),
      tag: image,
      labels: runImageLabels(image),
      ...(process.env.LAB_DOCKER_BUILDER === undefined
        ? {}
        : { builder: process.env.LAB_DOCKER_BUILDER }),
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  process.stdout.write(
    `lab: self-host image ${image}, ${built.image.slice(0, 19)}, ready in ${built.seconds} s.\n`,
  );
  project.provide("labHosted", { product: "self-host", image: built.image, registry });
  return async () => {
    const removed = await Effect.runPromise(
      removeRunImage(hostedTestsImages, image).pipe(Effect.provide(NodeServices.layer)),
    );
    process.stdout.write(
      removed
        ? `lab: removed this run's self-host image ${image}.\n`
        : `lab: this run's self-host image ${image} could not be removed. A run that starts a day from now or later removes it.\n`,
    );
  };
}
