import { resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import type { TestProject } from "vitest/node";
import { repositoryRoot } from "../implementation/call-site.ts";
import { buildSelfHostImage } from "../implementation/self-host.ts";
import { resultsDirectory } from "../contracts/run.ts";

export const hostedSelfHostImageVariable = "LAB_HOSTED_SELF_HOST_IMAGE";

export default async function setup(project: TestProject) {
  const shared = process.env[hostedSelfHostImageVariable];
  if (shared !== undefined && shared !== "") {
    project.provide("labHosted", { product: "self-host", image: shared });
    return;
  }
  const built = await Effect.runPromise(
    buildSelfHostImage({
      checkout: repositoryRoot,
      logFile: resolve(repositoryRoot, resultsDirectory, "hosted", "self-host-image.log"),
      ...(process.env.LAB_DOCKER_BUILDER === undefined
        ? {}
        : { builder: process.env.LAB_DOCKER_BUILDER }),
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  process.stdout.write(
    `lab: self-host image ${built.image.slice(0, 19)} ready in ${built.seconds} s.\n`,
  );
  project.provide("labHosted", { product: "self-host", image: built.image });
}
