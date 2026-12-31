import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { compareReleaseVersions } from "@executor-js/utils/release-version";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import pinned from "../../apps/cli/launcher/executor-1.json" with { type: "json" };

const checking = process.argv.slice(2).includes("--check");

const Package = Schema.Struct({
  versions: Schema.Record(
    Schema.String,
    Schema.Struct({ dist: Schema.Struct({ integrity: Schema.optional(Schema.String) }) }),
  ),
});

class Executor1Outdated extends Schema.TaggedError<Executor1Outdated>()("Executor1Outdated", {
  message: Schema.String,
}) {}

const program = Effect.gen(function* () {
  const { versions } = yield* HttpClient.get("https://registry.npmjs.org/executor").pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Package)),
  );
  const newest = Object.keys(versions)
    .filter((version) => /^1\.\d+\.\d+$/u.test(version))
    .toSorted(compareReleaseVersions)
    .at(-1);
  if (newest === undefined)
    return yield* new Executor1Outdated({ message: "npm lists no Executor 1 release" });
  const sha512: Record<string, string> = {};
  for (const target of Object.keys(pinned.sha512)) {
    const integrity = versions[`${newest}-${target}`]?.dist.integrity;
    if (integrity === undefined || !integrity.startsWith("sha512-"))
      return yield* new Executor1Outdated({
        message: `npm has no SHA-512 for Executor ${newest} on ${target}`,
      });
    sha512[target] = integrity.slice("sha512-".length);
  }
  const current = JSON.stringify({ version: newest, sha512 }, null, 2);
  if (current === JSON.stringify(pinned, null, 2))
    return yield* Console.log(`The npm launcher carries Executor ${newest}, npm's newest 1.x.`);
  if (checking)
    return yield* new Executor1Outdated({
      message: `The npm launcher carries Executor ${pinned.version}, but npm's newest 1.x is ${newest}. Run node scripts/releases/executor-1.ts and merge the change first.`,
    });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(
    path.join(import.meta.dirname, "../../apps/cli/launcher/executor-1.json"),
    `${current}\n`,
  );
  yield* Console.log(
    `The npm launcher now carries Executor ${newest} instead of ${pinned.version}.`,
  );
});

NodeRuntime.runMain(program.pipe(Effect.provide([NodeServices.layer, FetchHttpClient.layer])));
