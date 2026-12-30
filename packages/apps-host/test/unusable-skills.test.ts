import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { skill, skillFile, withSkillsHost } from "../testing/deployment-skills.ts";
import declarations from "./unusable-skills.verifies.ts";

const faults = {
  "no description": { name: "bad", description: "", says: "it has no description" },
  "only spaces": { name: "bad", description: "  ", says: "it has no description" },
  "long description": {
    name: "bad",
    description: "d".repeat(1_025),
    says: "its description has 1025 characters, and at most 1024 are allowed",
  },
  "name with a space": { name: "Not Allowed", description: "Reads.", says: "its name is not" },
} as const;
const Fault = Schema.Literals([
  "no description",
  "only spaces",
  "long description",
  "name with a space",
]);

tests(declarations, {
  "only-the-unusable-skill-is-left-out": property(
    { fault: Fault },
    ({ fault }) =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          const { name, description, says } = faults[fault];
          const broken = yield* host.install("Broken");
          const fine = yield* host.install("Fine");
          yield* broken.deploy({
            id: "dpl_broken",
            packaged: [skill("good", "Works."), skill(name, description)],
            served: [skill("live", "Served.")],
          });
          yield* fine.deploy({
            id: "dpl_fine",
            packaged: [skill("guide", "Another app's.")],
            served: [],
          });

          const { app } = broken;
          const listed = yield* host.request().listSkills({ app });
          expect(listed.skills.map((each) => each.name)).toEqual(["good", "live"]);
          expect(listed.unavailable?.reason).toContain(`The skill “${name}” is left out: ${says}`);
          const bundled = yield* host.request().bundleSkills({ app });
          expect(bundled.skills.map((each) => each.name)).toEqual(["good", "live"]);
          expect(yield* host.request().readSkill(skillFile(app, "good"))).toMatchObject({
            description: "Works.",
            revision: listed.revision,
          });
          if (name === "bad") {
            const refused = yield* Effect.flip(host.request().readSkill(skillFile(app, name)));
            expect(refused).toMatchObject({ reason: expect.stringContaining(says) });
          }
          expect(
            yield* Effect.flip(host.request().readSkill(skillFile(app, "unknown"))),
          ).toMatchObject({ _tag: "AppSkillNotFound" });

          const all = yield* host.mcp("tools/call", { name: "skills", arguments: {} });
          for (const expected of ["good", "live", "guide", says]) expect(all).toContain(expected);
          const called = yield* host.mcp("tools/call", {
            name: "call",
            arguments: { calls: { path: "tools.broken.greet", input: { name: "Ann" } } },
          });
          expect(called).toContain("hello Ann");
        }),
      ),
    { runs: 4 },
  ),
});
