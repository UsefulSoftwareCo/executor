import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateFrameworkReference } from "../../../../packages/apps/scripts/reference.ts";
import { recorder } from "./recording.ts";
import { lookIn, recordedHere } from "./results.ts";
import { checkout } from "./setup.ts";
import { appsBuild } from "./steps.ts";

type Reference = Awaited<ReturnType<typeof generateFrameworkReference>>;

export const frameworkReference = async (root: string): Promise<Reference> => {
  if (recorder() === undefined) return generateFrameworkReference();
  const place = { ...checkout(), root };
  const built = await recordedHere(place, appsBuild, lookIn(place));
  if (built === undefined) return generateFrameworkReference();
  const name = "packages/apps/dist/framework-reference.json";
  const content = await readFile(join(root, name)).catch(() => undefined);
  if (
    content === undefined ||
    createHash("sha256").update(content).digest("hex") !== built.outputs[name]
  )
    return generateFrameworkReference();
  return JSON.parse(content.toString("utf8"));
};
