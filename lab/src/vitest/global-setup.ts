import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { TestProject } from "vitest/node";
import { installEgressGuard } from "../implementation/egress.ts";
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
  await Effect.runPromise(createLocalTemplate(template, egress));
  const violations = egress.take();
  if (violations.length > 0)
    throw new Error(
      `Building the Local data template reached outside loopback:\n${violations.map((violation) => `  ${violation.via} ${violation.target} from ${violation.site}`).join("\n")}`,
    );
  project.provide("labTemplate", template);
  return () => rm(run, { recursive: true, force: true });
}
