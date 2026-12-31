import { Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { isWebSurface, type Journey, type JourneyProblem } from "../contracts/journey.ts";

export const Break = Schema.Struct({
  fails: Schema.NonEmptyString,
  why: Schema.NonEmptyString,
});
export type Break = typeof Break.Type;

export const breaksDirectory = "journeys/breaks";
export const breakFiles = (journey: string) => ({
  patch: `${breaksDirectory}/${journey}.patch`,
  description: `${breaksDirectory}/${journey}.json`,
});

const productRoots = ["apps/", "packages/"];
const notProduct = /(?:^|\/)(?:test|tests|__tests__|e2e)\/|\.test\.tsx?$|^journeys\/|^lab\//u;

export const patchedPaths = (patch: string) =>
  [...patch.matchAll(/^(?:---|\+\+\+) (?:[ab]\/)?(\S+)/gmu)]
    .map((match) => match[1] ?? "")
    .filter((file) => file !== "/dev/null");

export const allowedFailures = (journey: Journey) =>
  isWebSurface(journey.surface) || journey.surface === "desktop"
    ? { at: journey.checkpoints.map((checkpoint) => checkpoint.id), kinds: ["tree", "assertion"] }
    : {
        at: [...journey.checkpoints.map((checkpoint) => checkpoint.id), "transcript"],
        kinds: ["tree", "transcript", "assertion"],
      };

const applies = (root: string, patch: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make("git", ["apply", "--check", "-"], {
        cwd: root,
        stdin: Stream.make(new TextEncoder().encode(patch)),
        stdout: "ignore",
        stderr: "pipe",
      }),
    );
    const [stderr, code] = yield* Effect.all(
      [child.stderr.pipe(Stream.decodeText, Stream.mkString), child.exitCode],
      { concurrency: "unbounded" },
    );
    return Number(code) === 0 ? Option.none() : Option.some(stderr.trim());
  }).pipe(Effect.scoped);

export const checkBreaks = (root: string, journeys: ReadonlyArray<Journey>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const problems: Array<JourneyProblem> = [];
    const problem = (journey: string, message: string) => problems.push({ journey, message });
    const known = new Set(journeys.map((journey) => journey.id));
    for (const file of yield* fs
      .readDirectory(path.join(root, breaksDirectory))
      .pipe(Effect.orElseSucceed(() => [])))
      if (!known.has(file.replace(/\.(?:patch|json)$/u, "")))
        problem(file, `${breaksDirectory}/${file} belongs to no journey`);
    for (const journey of journeys) {
      const files = breakFiles(journey.id);
      const written = yield* fs
        .readFileString(path.join(root, files.description))
        .pipe(Effect.option);
      const patch = yield* fs.readFileString(path.join(root, files.patch)).pipe(Effect.option);
      if (Option.isNone(written) || Option.isNone(patch)) {
        problem(
          journey.id,
          `has no break: add ${[
            ...(Option.isNone(patch)
              ? [`${files.patch} (a change to product code under which it fails)`]
              : []),
            ...(Option.isNone(written)
              ? [
                  `${files.description} ({ "fails": "<checkpoint or transcript>", "why": "<one sentence>" })`,
                ]
              : []),
          ].join(" and ")}`,
        );
        continue;
      }
      const description = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Break))(
        written.value,
      ).pipe(Effect.option);
      if (Option.isNone(description)) {
        problem(
          journey.id,
          `${files.description} is not { "fails": "<checkpoint or transcript>", "why": "<one sentence>" } with both values filled in`,
        );
        continue;
      }
      const allowed = allowedFailures(journey);
      if (!allowed.at.includes(description.value.fails))
        problem(
          journey.id,
          `${files.description} names ${description.value.fails}; it must be one of ${allowed.at.join(", ")}`,
        );
      const paths = patchedPaths(patch.value);
      if (paths.length === 0) problem(journey.id, `${files.patch} changes no file`);
      for (const file of paths)
        if (!productRoots.some((prefix) => file.startsWith(prefix)) || notProduct.test(file))
          problem(
            journey.id,
            `${files.patch} changes ${file}; a break changes only product code under apps/ or packages/, never a test, a journey or the lab`,
          );
      const refused = yield* applies(root, patch.value);
      if (Option.isSome(refused))
        problem(journey.id, `${files.patch} no longer applies: ${refused.value.split("\n")[0]}`);
    }
    return problems;
  });
