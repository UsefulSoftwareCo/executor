import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

const project = fileURLToPath(new URL("./tsconfig.author.json", import.meta.url));

it.effect(
  "an author's app importing apps/openapi typechecks without skipLibCheck",
  () =>
    Effect.sync(() => spawnSync("npx", ["tsc", "-p", project], { encoding: "utf8" })).pipe(
      Effect.map((ran) => {
        expect(ran.stdout + ran.stderr).toBe("");
        expect(ran.status).toBe(0);
      }),
    ),
  120_000,
);
