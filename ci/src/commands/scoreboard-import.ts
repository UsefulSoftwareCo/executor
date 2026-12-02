import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, DateTime, Effect, FileSystem, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { cloudDeployDuration } from "../contracts/requirements.ts";
import type { Origin, SourceKind } from "../contracts/scoreboard.ts";
import { writeSource } from "../implementation/scoreboard/store.ts";

const research = Flag.String("research").pipe(
  Flag.withDescription("The research directory holding the reports and downloaded records"),
  Flag.withDefault("/tmp/ci-revamp-research"),
);
const deployLogs = Flag.String("deploy-logs").pipe(
  Flag.withDescription(
    "Round one's deploy rehearsal logs, with each landing's record and job list",
  ),
  Flag.withDefault("/tmp/ci-deploy-work/logs"),
);
const releaseRecords = Flag.String("release-records").pipe(
  Flag.withDescription("Every release record the release pipeline printed with `release records`"),
  Flag.withDefault("/tmp/ci-release2-logs/records.json"),
);
const out = Flag.String("out").pipe(
  Flag.withDescription("The scoreboard's records directory to write into"),
);

const Json = Schema.fromJsonString(Schema.Unknown);
const RunRef = Schema.Struct({ run: Schema.Struct({ id: Schema.String, ref: Schema.String }) });
const ResearchRow = Schema.Struct({ run: Schema.String, label: Schema.String });
const RecordRef = Schema.Struct({ commit: Schema.String, runUrl: Schema.NullOr(Schema.String) });
const WarmRow = Schema.Struct({ id: Schema.String });
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const ReleaseRef = Schema.Struct({ version: Schema.String, run: Schema.String });

const pairsTable = "§7.2 Slow and special cases";

const landingsOf = (text: string) =>
  new Map(
    text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const [at, id, ...rest] = line.split(" ");
        return [id!, { at: at!, commit: rest.at(-1)! }] as const;
      }),
  );

const pairRowsOf = (report: string) => {
  const section = report.slice(report.indexOf("### 7.2"), report.indexOf("### 7.3"));
  return section
    .split("\n")
    .filter((line) => line.startsWith("| Two landings"))
    .flatMap((line) => {
      const [, caseCell, result] = line.split("|").map((cell) => cell.trim());
      const served = [...result!.matchAll(/(r\d+)[^|]*?(\d+\.\d+) s/gu)].map((match) => ({
        id: match[1]!,
        seconds: Number(match[2]),
        through: /served through (r\d+)/u.exec(match[0])?.[1],
        row: caseCell!,
      }));
      return served;
    });
};

const importAll = Effect.fn("importAll")(function* (input: {
  readonly research: string;
  readonly deployLogs: string;
  readonly releaseRecords: string;
  readonly out: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const addedAt = DateTime.formatIso(yield* DateTime.now);
  const written: Array<string> = [];
  const write = (kind: SourceKind, id: string, origin: Origin, ref: string | null, body: unknown) =>
    writeSource(input.out, { kind, id, origin, ref, addedAt, body }).pipe(
      Effect.tap((file) => Effect.sync(() => written.push(file))),
    );
  const json = (file: string) =>
    fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Json)));
  const files = (directory: string, suffix: string) =>
    fs.exists(directory).pipe(
      Effect.flatMap((exists) => (exists ? fs.readDirectory(directory) : Effect.succeed([]))),
      Effect.map((names) =>
        names
          .filter((name) => name.endsWith(suffix))
          .toSorted()
          .map((name) => path.join(directory, name)),
      ),
    );

  const gateLog = path.join(input.research, "reports/build-gate-runs.jsonl");
  for (const line of (yield* fs.readFileString(gateLog))
    .split("\n")
    .filter((entry) => entry.trim() !== "")) {
    const body = yield* Schema.decodeUnknownEffect(Json)(line);
    const row = yield* Schema.decodeUnknownEffect(ResearchRow)(body);
    yield* write(
      "gate-research-log",
      `gate-round-one-${row.run}`,
      { file: gateLog, row: row.label, imported: "from-research-log" },
      "refs/heads/ci-revamp-gate",
      body,
    );
  }

  for (const directory of ["gate-reports", "gate2-reports"]) {
    for (const file of yield* files(
      path.join(input.research, "scoreboard-sources", directory),
      ".json",
    )) {
      const body = yield* json(file);
      const report = yield* Schema.decodeUnknownEffect(RunRef)(body);
      yield* write(
        "gate-report",
        `gate-${report.run.id}`,
        { file: `${file} (the run's gate-report artifact)`, imported: "no" },
        report.run.ref,
        body,
      );
    }
  }

  for (const file of yield* files(
    path.join(input.research, "scoreboard-sources", "flake-events"),
    ".jsonl",
  )) {
    const lines = (yield* fs.readFileString(file))
      .split("\n")
      .filter((entry) => entry.trim() !== "");
    for (const [index, line] of lines.entries())
      yield* write(
        "flake-event",
        `${path.basename(file, ".jsonl")}-${index + 1}`,
        {
          file: `${file} (the flake watch's flake-events artifact)`,
          row: String(index + 1),
          imported: "no",
        },
        "refs/heads/ci-revamp-gate2",
        yield* Schema.decodeUnknownEffect(Json)(line),
      );
  }

  const logs = yield* fs.readDirectory(input.deployLogs);
  for (const name of logs.filter((entry) => /^r\d+-record\.json$/u.test(entry)).toSorted()) {
    const file = path.join(input.deployLogs, name);
    const body = yield* json(file);
    yield* Schema.decodeUnknownEffect(RecordRef)(body);
    yield* write(
      "deploy-record",
      `deploy-${name.slice(0, -".json".length)}`,
      { file, row: name.slice(0, 3), imported: "no" },
      "refs/heads/ci-revamp-deploy",
      body,
    );
    const jobs = path.join(input.deployLogs, `${name.slice(0, 3)}-jobs.json`);
    if (yield* fs.exists(jobs))
      yield* write(
        "forge-jobs",
        `jobs-${name.slice(0, 3)}`,
        { file: jobs, imported: "no" },
        "refs/heads/ci-revamp-deploy",
        yield* json(jobs),
      );
  }

  const landingsFile = path.join(input.deployLogs, "landings.txt");
  const landings = landingsOf(yield* fs.readFileString(landingsFile));
  const warmFile = path.join(input.deployLogs, "warm.jsonl");
  for (const line of (yield* fs.readFileString(warmFile))
    .split("\n")
    .filter((entry) => entry.trim() !== "")) {
    const body = yield* Schema.decodeUnknownEffect(Json)(line);
    const row = yield* Schema.decodeUnknownEffect(WarmRow)(body);
    const landed = landings.get(row.id);
    if (landed === undefined)
      return yield* Effect.die(new Error(`${row.id} has no line in ${landingsFile}`));
    yield* write(
      "deploy-research-log",
      `warm-${row.id}`,
      {
        file: `${warmFile}, landing time from ${landingsFile}`,
        row: row.id,
        imported: "from-research-log",
      },
      "refs/heads/ci-revamp-deploy",
      { ...(yield* Schema.decodeUnknownEffect(Fields)(body)), landedAt: landed.at },
    );
  }

  const deployReport = path.join(input.research, "reports/build-deploy.md");
  for (const pair of pairRowsOf(yield* fs.readFileString(deployReport))) {
    const landed = landings.get(pair.id);
    if (landed === undefined)
      return yield* Effect.die(new Error(`${pair.id} has no line in ${landingsFile}`));
    yield* write(
      "report-table",
      `deploy-table-${pair.id}`,
      { file: deployReport, row: `${pairsTable}: ${pair.row}`, imported: "from-report-table" },
      "refs/heads/ci-revamp-deploy",
      {
        requirement: cloudDeployDuration.id,
        run: pair.id,
        title:
          pair.through === undefined
            ? `${pair.id}: second of two landings 30 s apart`
            : `${pair.id}: first of two landings 30 s apart, served through ${pair.through}`,
        commit: landed.commit,
        landedAt: landed.at,
        seconds: pair.seconds,
        where: "test stage test-ci-deploy, fresh GitHub-hosted machine",
      },
    );
  }

  if (yield* fs.exists(input.releaseRecords)) {
    const records = yield* json(input.releaseRecords);
    const list = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.Unknown))(records);
    for (const body of list) {
      const record = yield* Schema.decodeUnknownEffect(ReleaseRef)(body);
      const run = record.run.split("/runs/")[1]?.replace("/attempts/", "-") ?? "by-hand";
      yield* write(
        "release-record",
        `release-${record.version}-${run}`,
        {
          file: `${input.releaseRecords} (printed by \`release records\` from the product store)`,
          imported: "no",
        },
        null,
        body,
      );
    }
  }
  yield* Console.log(`Wrote ${written.length} source records into ${input.out}.`);
});

const command = Command.make(
  "scoreboard-import",
  { research, deployLogs, releaseRecords, out },
  (options) => importAll(options),
).pipe(
  Command.withDescription(
    "One-off: put the runs measured before the scoreboard existed into its records directory, marking those read from a report's table or a research log",
  ),
);

NodeRuntime.runMain(
  Command.run(command, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer)),
);
