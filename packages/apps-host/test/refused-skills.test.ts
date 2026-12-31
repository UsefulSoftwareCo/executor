import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { refusedSkillMessages } from "../src/node/refused-skills.ts";
import declarations from "./refused-skills.verifies.ts";

const server = { path: "/mcp", name: "greeter", version: "1.0.0", instructions: null };

tests(declarations, {
  "each-refused-skill-is-named": property(
    {
      refused: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
      reason: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5_000 })),
      address: Schema.Literals([0, 5_000]),
    },
    ({ refused, reason, address }) =>
      Effect.sync(() => {
        const uriOf = (index: number) => `skill://skill-${index}/${"a".repeat(address)}SKILL.md`;
        const why = "SKILL.md must begin with YAML frontmatter";
        const refusedSkills = Array.from({ length: refused }, (_, index) => ({
          uri: uriOf(index),
          reason: `${why}${"!".repeat(reason)}`,
        }));
        const said = refusedSkillMessages({ ...server, refusedSkills });
        expect(said).toHaveLength(refused);
        said.forEach((message, index) => {
          expect(message.startsWith(`“${uriOf(index).slice(0, 200)}”: ${why}`)).toBe(true);
          expect(message).toContain("The app was deployed without this skill");
          expect(message.length).toBeLessThan(700);
        });
        for (const mcp of [server, null, "unknown"] as const)
          expect(refusedSkillMessages(mcp)).toEqual([]);
      }),
  ),
});
