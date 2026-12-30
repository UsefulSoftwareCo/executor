import { Config, Effect, FileSystem, Option, Schema } from "effect";
import { DeployRecord } from "../contracts/deploy.ts";

const short = (commit: string) => commit.slice(0, 10);

const seconds = (from: string | null, to: string | null) =>
  from === null || to === null ? null : (Date.parse(to) - Date.parse(from)) / 1000;

const headline = (record: DeployRecord) => {
  const after = seconds(record.landedAt, record.servingAt);
  switch (record.outcome) {
    case "serving":
      return `**${record.stage} serves ${short(record.commit)}**${after === null ? "" : `, ${after} s after it landed`}.`;
    case "superseded":
      return `**${short(record.commit)} was superseded**: a newer commit on the branch deploys it.`;
    case "failed":
      return `**${record.stage} did not serve ${short(record.commit)}.** ${record.failure ?? ""}`;
    case "rolled-back":
      return `**${record.stage} serves ${short(record.commit)} again**, rolled back from ${short(record.rollbackOf ?? "")}.`;
  }
};

const recordLines = (record: DeployRecord) => [
  headline(record),
  "",
  "| Phase | Seconds |",
  "|---|---|",
  ...record.phases.map((phase) => `| ${phase.phase} | ${phase.seconds} |`),
  "",
  ...(record.alchemy === null
    ? []
    : [
        `Plan: ${record.alchemy.plan}. Changed: ${record.alchemy.changed.join(", ") || "nothing"}.`,
        "",
      ]),
  ...(record.objects === null
    ? []
    : [
        `Durable Objects on the new code: ${
          record.objects.servingAfterSeconds === null
            ? `not all (${record.objects.stoppedBecause}; waiting on ${record.objects.waiting.join(", ")})`
            : `${record.objects.servingAfterSeconds} s after landing`
        }. ${Object.entries(record.objects.adopted)
          .map(([name, seen]) => `${name} ${seen.servingAfterSeconds} s`)
          .join(", ")}`,
        "",
      ]),
  ...(record.runUrl === null ? [] : [`Run: ${record.runUrl}`, ""]),
];

export const summaryLines = (
  record: DeployRecord,
  restored: { readonly record: DeployRecord; readonly moved: ReadonlyArray<string> } | null,
) => [
  "## Cloud deploy",
  "",
  ...recordLines(record),
  ...(restored === null
    ? []
    : [
        "## Automatic rollback",
        "",
        `Re-activated ${restored.moved.length} Workers: ${restored.moved.join(", ") || "none needed"}.`,
        "",
        ...recordLines(restored.record),
        `Revert ${short(record.commit)} on the branch: the next deploy ships whatever the branch holds.`,
        "",
      ]),
];

export const writeSummary = (
  record: DeployRecord,
  restored: { readonly record: DeployRecord; readonly moved: ReadonlyArray<string> } | null,
) =>
  Effect.gen(function* () {
    const file = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(Config.option);
    if (Option.isNone(file) || file.value === "") return;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(file.value, `${summaryLines(record, restored).join("\n")}\n`, {
      flag: "a",
    });
  }).pipe(Effect.orElseSucceed(() => undefined));

export const writeRecordFile = (record: DeployRecord, recordFile: string | null) =>
  Effect.gen(function* () {
    if (recordFile === null) return;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      recordFile,
      yield* Schema.encodeEffect(Schema.fromJsonString(DeployRecord))(record),
    );
  }).pipe(Effect.orDie);

export const reportOutcome = (
  record: DeployRecord,
  restored: { readonly record: DeployRecord; readonly moved: ReadonlyArray<string> } | null,
  recordFile: string | null,
) => Effect.andThen(writeSummary(record, restored), writeRecordFile(record, recordFile));
