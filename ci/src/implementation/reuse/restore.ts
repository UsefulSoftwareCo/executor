import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { publishInto } from "../../../../packages/apps/scripts/publish-build.ts";
import {
  fetchOutputs,
  findResult,
  keepRecord,
  lookIn,
  outputsAreCurrent,
  type Look,
  type Place,
  type Result,
} from "./results.ts";
import type { Step } from "./steps.ts";

export const restoreStep = async (
  place: Place,
  step: Step,
  look: Look = lookIn(place),
): Promise<Result | undefined> => {
  const result = await findResult(place, step, look);
  if (result === undefined) return undefined;
  if (await outputsAreCurrent(place.root, step.outputs, result)) {
    await keepRecord(place, result);
    return result;
  }
  const beside = join(place.root, "packages/apps", `.apps-build-${process.pid}-`);
  const scratch = await mkdtemp(beside);
  try {
    if (!(await fetchOutputs(place, result, scratch))) return undefined;
    if (step.outputs.kind === "directory")
      await publishInto(join(scratch, step.outputs.path), join(place.root, step.outputs.path));
    else
      for (const name of Object.keys(result.outputs)) {
        await mkdir(dirname(join(place.root, name)), { recursive: true });
        await rename(join(scratch, name), join(place.root, name));
      }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  if (!(await outputsAreCurrent(place.root, step.outputs, result))) return undefined;
  await keepRecord(place, result);
  return result;
};
