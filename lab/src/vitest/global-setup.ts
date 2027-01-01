import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { TestProject } from "vitest/node";
import { installEgressGuard } from "../implementation/egress.ts";
import { writeEmptyCluster } from "../implementation/empty-database.ts";
import { createLocalTemplate } from "../implementation/in-process-local.ts";
import { makeRunCopy, startClearing } from "../implementation/run-copies.ts";
import { t0FromSeed } from "../contracts/run.ts";

export default async function setup(project: TestProject) {
  const seed = Number(process.env.LAB_SEED);
  const t0 = t0FromSeed(seed);
  process.stdout.write(
    `lab: seed ${seed}, T0 ${new Date(t0).toISOString()}, TZ ${process.env.TZ}, LANG ${process.env.LANG}. Replay with LAB_SEED=${seed}.\n`,
  );
  const egress = installEgressGuard();
  startClearing();
  const run = makeRunCopy("executor-lab-run-");
  const template = join(run, "template");
  await mkdir(template);
  const emptyCluster = join(run, "empty-cluster.tar");
  const [local, cluster] = await Promise.allSettled([
    Effect.runPromise(createLocalTemplate(template, egress)),
    writeEmptyCluster(emptyCluster),
  ]);
  for (const [name, prepared] of [
    ["Local data template", local],
    ["empty database cluster", cluster],
  ] as const)
    if (prepared.status === "rejected") {
      await rm(run, { recursive: true, force: true });
      throw new Error(`The run's ${name} could not be made`, { cause: prepared.reason });
    }
  const violations = egress.take();
  if (violations.length > 0)
    throw new Error(
      `Building the Local data template reached outside loopback:\n${violations.map((violation) => `  ${violation.via} ${violation.target} from ${violation.site}`).join("\n")}`,
    );
  project.provide("labTemplate", template);
  project.provide("labEmptyCluster", emptyCluster);
  return () => rm(run, { recursive: true, force: true });
}
