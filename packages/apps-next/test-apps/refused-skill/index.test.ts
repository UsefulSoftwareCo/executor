import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { refusedSkills } from "../../src/internal/refused-skills.ts";
import { app, withCatalog } from "./index.ts";

const refusedBy = <A, E, R>(use: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    refusedSkills.length = 0;
    const answer = yield* use;
    return { answer, refused: [...refusedSkills] };
  });

it.effect("a skill that is refused leaves the app's tools and other skills, and is told once", () =>
  Effect.gen(function* () {
    const tested = yield* Testing.make(app);
    const { answer, refused } = yield* refusedBy(
      Effect.all({
        call: tested.callTool("greet", { name: "Ann" }, { as: "u1" }),
        again: tested.callTool("greet", { name: "Ann" }, { as: "u1" }),
        tools: tested.listTools({ as: "u1" }),
        skills: tested.listSkills({ as: "u1" }),
      }),
    );
    expect(answer.call.isError ?? false).toBe(false);
    expect(answer.call.structured ?? answer.call.text).toBe("hello Ann");
    expect(answer.tools.map((tool) => tool.name)).toEqual(["greet"]);
    expect(answer.skills.map((skill) => skill.uri)).toEqual(["skill://good/SKILL.md"]);
    expect(answer.skills[0]?.frontmatter).toMatchObject({ description: "Works." });

    expect(refused.map(({ uri }) => uri)).toEqual([
      "skill://plain/SKILL.md",
      "skill://other/SKILL.md",
      "skill://good/SKILL.md",
      "a skill without a uri",
    ]);
    expect(refused[0]?.reason).toContain("SKILL.md must begin with YAML frontmatter");
    expect(refused[1]?.reason).toContain('must equal "other"');
    expect(refused[3]?.reason).toBe("it is registered without a uri");
  }).pipe(Effect.scoped),
);

it.effect(
  "a catalog of skills is still served when the app's one registered skill is refused",
  () =>
    Effect.gen(function* () {
      const tested = yield* Testing.make(withCatalog);
      const { answer, refused } = yield* refusedBy(tested.listSkills({ as: "u1" }));
      expect(answer).toEqual([]);
      expect(refused.map(({ uri }) => uri)).toEqual(["skill://plain/SKILL.md"]);
    }).pipe(Effect.scoped),
);
