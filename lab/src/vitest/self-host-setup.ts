import { resolve } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import type { TestProject } from "vitest/node";
import { repositoryRoot } from "../implementation/call-site.ts";
import { buildSelfHostImage } from "../implementation/self-host.ts";
import { packForRegistry } from "../implementation/npm-registry.ts";
import { resultsDirectory } from "../contracts/run.ts";

export const hostedSelfHostImageVariable = "LAB_HOSTED_SELF_HOST_IMAGE";

const packRegistry = () =>
  Effect.runPromise(
    packForRegistry({
      from: resolve(repositoryRoot, "packages", "apps", "dist"),
      out: resolve(repositoryRoot, resultsDirectory, "hosted", "npm-registry"),
    }).pipe(Effect.provide(NodeServices.layer)),
  );

export default async function setup(project: TestProject) {
  const shared = process.env[hostedSelfHostImageVariable];
  if (shared !== undefined && shared !== "") {
    const registry = (await packRegistry()).directory;
    project.provide("labHosted", { product: "self-host", image: shared, registry });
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
  const registry = (await packRegistry()).directory;
  project.provide("labHosted", { product: "self-host", image: built.image, registry });
}
