import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./unreadable-skill.verifies.ts";

const index = `import { defineApp, object, query, router, string } from "apps";
import notes from "./skills/colon/notes.json";

const hello = query(
  { description: "Greet a customer", input: object({}), output: string() },
  async () => "hello " + notes.name,
);

export default defineApp({}, { tools: router({ hello }) });
`;
const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\nRead me.\n`;

const Release = Schema.Struct({ version: Schema.String });
const Deployed = Schema.Struct({
  warnings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});

tests(declarations, {
  "only-the-unreadable-skill-is-left-out": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const mcp = yield* host.mcp;
      const answer = <A>(
        schema: Schema.Codec<A, unknown>,
        request: HttpClientRequest.HttpClientRequest,
      ) =>
        client.execute(request).pipe(
          Effect.flatMap((response) => response.text),
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(schema))),
          Effect.scoped,
          Effect.orDie,
        );
      const { version } = yield* answer(Release, HttpClientRequest.get("/api/framework/release"));
      const deploy = (
        target: { readonly name: string } | { readonly app: string },
        skills: Readonly<Record<string, string>>,
      ) =>
        answer(
          Deployed,
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
            owner: "local",
            ...target,
            files: Object.entries({
              "index.ts": index,
              "package.json": JSON.stringify({
                name: "desk",
                private: true,
                type: "module",
                dependencies: { apps: version },
              }),
              "skills/colon/notes.json": '{ "name": "Ann" }',
              ...skills,
            }).map(([path, content]) => ({ path, content })),
          }),
        );
      const served = Effect.gen(function* () {
        const skills = yield* mcp.callTool("skills", { app: "desk" });
        const called = yield* mcp.callTool("call", {
          calls: { path: "tools.desk.hello", input: {} },
        });
        return { skills, called };
      });
      const names = (...expected: ReadonlyArray<string>) => ({
        structuredContent: { skills: expected.map((name) => ({ name })) },
      });
      const greets = {
        structuredContent: { execution: { value: { ok: true, value: "hello Ann" } } },
      };

      const good = {
        "skills/good/SKILL.md": skill("good", "Works."),
        "skills/good/tips.md": "Keep it short.",
      };
      const broken = yield* deploy(
        { name: "Desk" },
        {
          ...good,
          "skills/colon/SKILL.md": skill("colon", "In the new format (apps 2): an ordinary one."),
          "skills/plain/SKILL.md": "No header.",
          "skills/other/SKILL.md": skill("another", "Its folder has another name."),
          "skills/wordy/SKILL.md": skill("wordy", "a".repeat(1_035)),
          "skills/long/SKILL.md": `---\nname: long\ndescription: Works.\nmetadata:\n  notes: ${"a".repeat(9_000)}\n---\n`,
        },
      );
      expect(broken.warnings?.map(({ code }) => code)).toEqual([
        "SkillLeftOut",
        "SkillLeftOut",
        "SkillLeftOut",
        "SkillLeftOut",
        "SkillsNotChecked",
      ]);
      expect(broken.warnings?.at(-1)?.message).toContain("“skills/long/SKILL.md”");
      expect(broken.warnings?.map(({ message }) => message.split(" The app was")[0])).toEqual(
        expect.arrayContaining([
          "“skills/colon/SKILL.md”: its header could not be read as YAML, for example because a text with a colon has no quotes.",
          "“skills/plain/SKILL.md”: it has no header between --- lines.",
          "“skills/other/SKILL.md”: its name differs from the name of its folder.",
          "“skills/wordy/SKILL.md”: its description has 1035 characters, and at most 1024 are allowed.",
        ]),
      );
      const withBroken = yield* served;
      expect(withBroken.skills).toMatchObject(names("good", "long"));
      expect(withBroken.called).toMatchObject(greets);
      expect(yield* mcp.callTool("skills", { app: "desk", name: "good/tips.md" })).toMatchObject({
        structuredContent: { name: "good", file: "tips.md", content: "Keep it short." },
      });
      const leftOut = yield* mcp.callTool("skills", { app: "desk", name: "colon/SKILL.md" });
      expect(JSON.stringify(leftOut)).toContain("no skill or page named");
      expect(JSON.stringify(leftOut)).toContain("colon/SKILL.md");

      const fixed = yield* deploy(
        { app: broken.app.id },
        {
          ...good,
          "skills/colon/SKILL.md": skill("colon", '"In the new format (apps 2): fine."'),
        },
      );
      const fixedCodes = fixed.warnings?.map(({ code }) => code) ?? [];
      expect(fixedCodes).not.toContain("SkillLeftOut");
      expect(fixedCodes).not.toContain("SkillsNotChecked");
      const afterwards = yield* served;
      expect(afterwards.skills).toMatchObject(names("colon", "good"));
      expect(afterwards.called).toMatchObject(greets);

      const again = yield* deploy(
        { app: broken.app.id },
        { ...good, "skills/plain/SKILL.md": "No header." },
      );
      expect(again.warnings?.[0]?.code).toMatch(/^(?:Source|RunningChanges)/u);
      expect(again.warnings?.at(-1)?.code).toBe("SkillLeftOut");
    }),
});
