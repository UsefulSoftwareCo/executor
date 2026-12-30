import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

it.effect(
  "listSkills lists a catalog's skills with their files, and readSkill reads a text file and a binary one",
  () =>
    Effect.gen(function* () {
      const tested = yield* Testing.make(app);
      const skills = yield* tested.listSkills({ as: "u1" });
      expect(skills.map((skill) => skill.uri).sort()).toEqual([
        "skill://brand/SKILL.md",
        "skill://refunds/SKILL.md",
      ]);
      const refunds = skills.find((skill) => skill.uri === "skill://refunds/SKILL.md");
      expect(refunds?.frontmatter).toMatchObject({
        name: "refunds",
        description: "Process refunds with the billing tools",
      });
      expect(refunds?.files.map((file) => file.uri).sort()).toEqual([
        "skill://refunds/SKILL.md",
        "skill://refunds/references/policy.md",
      ]);
      const policy = yield* tested.readSkill("skill://refunds/references/policy.md", { as: "u1" });
      expect(policy.text).toBe("Refunds above 500 need a manager.\n");
      const mark = yield* tested.readSkill("skill://brand/assets/mark.png", { as: "u1" });
      expect(mark.mimeType).toBe("image/png");
      expect(mark.bytes?.slice(0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    }).pipe(Effect.scoped),
);
