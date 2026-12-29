import type { GatePlan } from "../../contracts/gate.ts";

const short = (sha: string) => sha.slice(0, 10);
const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

export const renderPlan = (plan: GatePlan) => {
  const lines = [
    `plan for ${short(plan.commits.tested)} (head ${short(plan.commits.head)}, base ${short(plan.commits.base)}, ${plan.kind}): ${plan.changedFiles.length} files changed`,
  ];
  if (plan.proofCode.touched)
    lines.push(
      `!! the change touches the code that produces proof: ${plan.proofCode.paths.slice(0, 6).join(", ")}${plan.proofCode.paths.length > 6 ? ` and ${plan.proofCode.paths.length - 6} more` : ""}`,
    );
  lines.push(
    plan.hosted.planned
      ? `hosted tests: run, because ${plan.hosted.because.join("; ")}`
      : "hosted tests: not affected, so not run",
    plan.appsNext?.planned === true
      ? `apps 2 tests: run, because ${plan.appsNext.because.join("; ")}`
      : "apps 2 tests: not affected, so not run",
  );
  const journeys = plan.journeys;
  if (journeys.planned.length === 0)
    lines.push(
      `journeys: none of the ${journeys.considered} journeys is affected, so none runs and the proof has no journey evidence`,
    );
  else {
    lines.push(
      `journeys: ${journeys.planned.length} of ${journeys.considered} planned, on ${journeys.shards.length} machine${journeys.shards.length === 1 ? "" : "s"}`,
    );
    for (const reason of journeys.sharedReasons) lines.push(`  every journey, because ${reason}`);
    for (const journey of journeys.planned) {
      if (journey.because.length > 0) lines.push(`  ${journey.id}: ${journey.because[0]}`);
      for (const reason of journey.because.slice(1)) lines.push(`    also: ${reason}`);
      if (journey.expectedChanged.length > 0)
        lines.push(`    expected to change: ${journey.expectedChanged.join(", ")}`);
      if (journey.newRecordings.length > 0)
        lines.push(`    newly recorded: ${journey.newRecordings.join(", ")}`);
    }
    for (const shard of journeys.shards)
      lines.push(
        `  machine ${shard.index}: ${shard.files.join(", ")} (about ${seconds(shard.estimatedMs)} of journey time)`,
      );
  }
  if (journeys.notAffected.length > 0)
    lines.push(`  not affected: ${journeys.notAffected.join(", ")}`);
  if (journeys.unattributedContract.length > 0)
    lines.push(
      `  contract changes that name no journeyed entrypoint: ${journeys.unattributedContract.join(", ")}`,
    );
  return lines.join("\n");
};
