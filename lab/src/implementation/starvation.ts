import { randomUUID } from "node:crypto";
import { existsSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { starvationHoldsVariable, starvationSliceVariable } from "../contracts/starvation.ts";

const holdsDirectory = () => {
  const value = process.env[starvationHoldsVariable];
  return value === undefined || value === "" ? undefined : value;
};

export const starvedContainerArguments = (): ReadonlyArray<string> => {
  const slice = process.env[starvationSliceVariable];
  return slice === undefined || slice === "" ? [] : ["--cgroup-parent", slice];
};

const held = (directory: string, id: string) =>
  new Promise<void>((resolve) => {
    const acknowledged = join(directory, `${id}.held`);
    const watcher = watch(directory, () => {
      if (!existsSync(acknowledged)) return;
      watcher.close();
      resolve();
    });
    writeFileSync(join(directory, `${id}.want`), "");
    if (existsSync(acknowledged)) {
      watcher.close();
      resolve();
    }
  });

export const holdStarvation = Effect.gen(function* () {
  const directory = holdsDirectory();
  if (directory === undefined) return;
  const id = `${process.pid}-${randomUUID()}`;
  yield* Effect.acquireRelease(
    Effect.promise(() => held(directory, id)),
    () =>
      Effect.sync(() => {
        rmSync(join(directory, `${id}.want`), { force: true });
        rmSync(join(directory, `${id}.held`), { force: true });
      }),
  );
});
