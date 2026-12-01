import { Config, Effect, FileSystem } from "effect";
import { Target } from "./platform.ts";

export const ownShippedSets = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const target = yield* Target;
    const source = yield* Config.NonEmptyString("E2E_APPS_HOST_SHIPPED_VENDOR").pipe(Effect.orDie);
    for (const needed of ["supported.json", "page-files.json"])
      if (!(yield* fs.exists(`${source}/${needed}`)))
        return yield* Effect.die(
          new Error(
            `The run's prepared shipped sets at ${source} have no ${needed}. bun run e2e:prepare builds them (its e2e:vendor step).`,
          ),
        );
    const directory = `${target.directory}/${name}`;
    const vendor = `${directory}/vendor`;
    yield* fs.makeDirectory(directory, { recursive: true });
    yield* fs.copy(source, vendor);
    return { directory, vendor, supported: yield* fs.readFileString(`${vendor}/supported.json`) };
  });
