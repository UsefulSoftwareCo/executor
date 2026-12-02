import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { resultsDirectory } from "../../lab/src/contracts/run.ts";
import { repositoryRoot } from "../../lab/src/implementation/call-site.ts";
import { buildSelfHostImage } from "../../lab/src/implementation/self-host.ts";
import { prepareCloudTemplate } from "../../lab/src/vitest/cloud-setup.ts";

const started = performance.now();
const [image] = await Promise.all([
  Effect.runPromise(
    buildSelfHostImage({
      checkout: repositoryRoot,
      logFile: join(repositoryRoot, resultsDirectory, "hosted", "self-host-image.log"),
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
  prepareCloudTemplate(),
]);
process.stdout.write(
  `hosted session ready: ${JSON.stringify({ image: image.image, startMs: Math.round(performance.now() - started), imageSeconds: image.seconds })}\n`,
);
