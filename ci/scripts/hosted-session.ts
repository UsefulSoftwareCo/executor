import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { resultsDirectory } from "../../lab/src/contracts/run.ts";
import { repositoryRoot } from "../../lab/src/implementation/call-site.ts";
import { buildSelfHostImage } from "../../lab/src/implementation/self-host.ts";
import { prepareCloudTemplate } from "../../lab/src/vitest/cloud-setup.ts";

const dockerConfig = mkdtempSync(join(tmpdir(), "executor-docker-config-"));
const previousDockerConfig = process.env.DOCKER_CONFIG;
process.env.DOCKER_CONFIG = dockerConfig;

const started = performance.now();
try {
  const [image] = await Promise.all([
    Effect.runPromise(
      buildSelfHostImage({
        checkout: repositoryRoot,
        builder: "default",
        logFile: join(repositoryRoot, resultsDirectory, "hosted", "self-host-image.log"),
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
    prepareCloudTemplate(),
  ]);
  process.stdout.write(
    `hosted session ready: ${JSON.stringify({ image: image.image, startMs: Math.round(performance.now() - started), imageSeconds: image.seconds })}\n`,
  );
} finally {
  if (previousDockerConfig === undefined) delete process.env.DOCKER_CONFIG;
  else process.env.DOCKER_CONFIG = previousDockerConfig;
  rmSync(dockerConfig, { recursive: true, force: true });
}
