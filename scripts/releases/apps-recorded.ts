import { createHash } from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { AppsReleaseMismatch, pack, staged, stagedVersion, unpack } from "./apps-package.ts";

const recordFile = "packages/apps/released.json";
const recordCommand = "bun run apps:record";
const Recorded = Schema.Record(Schema.String, Schema.String);

const contentOf = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lines: Array<string> = [];
    for (const entry of (yield* fs.readDirectory(directory, { recursive: true })).toSorted()) {
      const file = path.join(directory, entry);
      if ((yield* fs.stat(file)).type !== "File") continue;
      const bytes = yield* fs.readFile(file);
      lines.push(`${entry}\0${createHash("sha256").update(bytes).digest("hex")}`);
    }
    return `sha256-${createHash("sha256").update(lines.join("\n")).digest("hex")}`;
  });

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const recording = process.argv.includes("--record");
  const version = yield* stagedVersion(staged);
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "apps-recorded-" });
  const packed = yield* pack(staged, path.join(scratch, "pack"));
  const content = yield* contentOf(yield* unpack(packed.archive, path.join(scratch, "files")));
  const record = (yield* fs.exists(recordFile))
    ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Recorded))(
        yield* fs.readFileString(recordFile),
      )
    : {};
  const recorded = record[version];
  if (recorded === content)
    return yield* Console.log(`apps@${version} is what ${recordFile} records for it.`);
  if (recorded !== undefined)
    return yield* new AppsReleaseMismatch({
      message:
        `The apps package built here differs from apps@${version} as ${recordFile} records it. ` +
        "A version, once recorded, never changes: npm and Cloud serve those bytes under that number. " +
        `Give packages/apps/package.json a higher version, run \`bun install\`, then \`${recordCommand}\`, ` +
        "and commit both. See notes/apps-publishing.md.",
    });
  if (!recording)
    return yield* new AppsReleaseMismatch({
      message:
        `${recordFile} has no entry for apps@${version}. If this pull request gives the apps package ` +
        `a new version, run \`${recordCommand}\` and commit ${recordFile}; if it did not mean to, ` +
        "put back the version of the commit it starts from.",
    });
  yield* fs.writeFileString(
    recordFile,
    `${JSON.stringify({ ...record, [version]: content }, null, 2)}\n`,
  );
  yield* Console.log(`Recorded apps@${version} in ${recordFile}.`);
});

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
