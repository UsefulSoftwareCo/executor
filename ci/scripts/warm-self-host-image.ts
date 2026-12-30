import { join } from "node:path";
import { parseArgs } from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { buildSelfHostImage } from "../../lab/src/implementation/self-host.ts";

const { values } = parseArgs({ options: { log: { type: "string" } } });
const log =
  values.log ??
  (() => {
    process.stderr.write(
      "warm self-host image: Usage: node ci/scripts/warm-self-host-image.ts --log <file>\n  Builds the self-host image this machine's journeys will build, so their build finds every step already done.\n",
    );
    return process.exit(1);
  })();
const checkout = join(import.meta.dirname, "..", "..");
const built = await Effect.runPromise(
  buildSelfHostImage({ checkout, logFile: log, tag: "executor-lab-selfhost:warm-after" }).pipe(
    Effect.provide(NodeServices.layer),
  ),
);
process.stdout.write(
  `warm self-host image: built from ${checkout} in ${built.seconds} s, given ${built.given.length === 0 ? "no stages" : built.given.join(", ")}, packages ${built.packagesGiven ? "from the cache" : "from the registry"}\n`,
);
