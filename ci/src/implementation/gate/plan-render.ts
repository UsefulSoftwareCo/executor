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
  );
  const journeys = plan.journeys;
  if (journeys.planned.length === 0)
    lines.push(
      `journeys: none of the ${journeys.considered} journeys is affected, so none runs and the proof has nothing to show before and after`,
    );
  else {
    lines.push(
      `journeys: ${journeys.planned.length} of ${journeys.considered} planned, on ${journeys.shards.length} machine${journeys.shards.length === 1 ? "" : "s"} per side`,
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
    if (journeys.overlays.length > 0)
      lines.push(
        `  base side gets bootstrap overlay ${journeys.overlays.map(short).join(", ")}: the base predates a signal the journeys wait on`,
      );
  }
  if (journeys.notAffected.length > 0)
    lines.push(`  not affected: ${journeys.notAffected.join(", ")}`);
  if (journeys.unattributedContract.length > 0)
    lines.push(
      `  contract changes that name no journeyed entrypoint: ${journeys.unattributedContract.join(", ")}`,
    );
  const progress = admissionProgressOf(plan.admission);
  if (progress.length > 0) lines.push(`admission progress: ${progress}`);
  for (const admission of plan.admission)
    lines.push(
      `admission of ${admission.kind} ${admission.journey === undefined ? admission.file : `journey ${admission.journey} (${admission.file})`}: ${admission.state}, ${admission.passes === undefined ? "" : `${admission.passes.earned} of ${admission.passes.required} passes earned, `}${admission.done} of ${admission.units} units finished${admission.failed.length > 0 ? `; failed: ${admission.failed.join(", ")}` : ""}`,
    );
  const units = plan.admissionUnits;
  if (units.now.length + units.later.length + units.deferred > 0)
    lines.push(
      `admission units: ${units.now.length} run now (the verdict waits for them, slowest about ${seconds(Math.max(0, ...units.now.map((unit) => unit.estimatedMs)))}), ${units.later.length} run after the verdict and keep their results, ${units.deferred} wait for a later push`,
    );
  const shortened = [...units.now, ...units.later].filter((unit) => unit.memoryNote !== undefined);
  for (const unit of shortened)
    lines.push(
      `admission batch ${unit.journeys?.map((member) => member.journey).join(", ") ?? unit.file} ${unit.memoryNote}`,
    );
  if (plan.admissionBudget.sample === true)
    lines.push(
      `admission sample (GATE_ADMISSION_SAMPLE is "one of each"): one pending unit of each kind (a test file, a hosted test file, Local, Cloud and self-host journeys, each harness check) in each cell load, idle and starved; the awaitable ones run now and the rest in the backlog. ${units.deferred} units wait; unset GATE_ADMISSION_SAMPLE for the full admission.`,
    );
  else if (plan.admissionBudget.units === 0 && units.deferred > 0)
    lines.push(
      `${plan.admissionBudget.variable} is 0, so no new or changed test file or journey is admitted on this push: ${plan.admission.filter((entry) => entry.state === "pending" && !entry.file.startsWith("harness:")).length} are waiting, nothing admitted earlier is lost, and the verdict cannot pass while any of them waits. Harness checks are not held to that budget: the ${units.later.length} units in the backlog are theirs.`,
    );
  else if (units.deferred > 0 || plan.kind === "local")
    lines.push(
      `admission budget: ${plan.admissionBudget.units} units a push (${plan.admissionBudget.set ? `set by ${plan.admissionBudget.variable}` : `the default while ${plan.admissionBudget.variable} is unset`})${plan.kind === "local" ? `; this is a local plan, and the gate's budget comes from the repository variable ${plan.admissionBudget.variable}, so the gate may run fewer units a push than this plan lists: set ${plan.admissionBudget.variable} to the repository's value to see the gate's split` : ""}`,
    );
  return lines.join("\n");
};

const counted = (value: number) => value.toLocaleString("en-US");

export const admissionProgressOf = (
  entries: ReadonlyArray<{
    readonly kind: string;
    readonly file: string;
    readonly passes?: { readonly earned: number; readonly required: number };
  }>,
) => {
  const totals = new Map<string, { earned: number; required: number }>();
  for (const entry of entries) {
    if (entry.passes === undefined) continue;
    const label = entry.file.startsWith("harness:") ? `${entry.file} check` : entry.kind;
    const total = totals.get(label) ?? { earned: 0, required: 0 };
    total.earned += Math.min(entry.passes.earned, entry.passes.required);
    total.required += entry.passes.required;
    totals.set(label, total);
  }
  return [...totals.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(
      ([label, total]) =>
        `${label}: ${counted(total.earned)} of ${counted(total.required)} passes earned`,
    )
    .join("; ");
};
