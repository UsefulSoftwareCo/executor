import { Config, Effect, FileSystem, Option } from "effect";
import { Target } from "./platform.ts";

export const ownShippedSets = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const target = yield* Target;
    const given = yield* Config.option(Config.NonEmptyString("E2E_APPS_HOST_SHIPPED_VENDOR"));
    if (Option.isNone(given))
      return yield* Effect.die(
        new Error(
          "E2E_APPS_HOST_SHIPPED_VENDOR is not set, so this scenario has no shipped sets to copy: an installed CLI's run takes them from the package beside EXECUTOR_E2E_LOCAL_ENTRY, and a run from source from bun run e2e:prepare (its e2e:vendor step).",
        ),
      );
    const source = given.value;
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
