import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  headerCharacters,
  headersTogether,
  leftOutReasons,
  packagedSkills,
} from "../src/node/packaged-skills.ts";
import declarations from "./packaged-skills.verifies.ts";

const document = (...header: ReadonlyArray<string>) =>
  ["---", ...header, "---", "", "Follow it.", ""].join("\n");
const readable = {
  plain: [document("name: bad", "description: Reads notes."), "bad", "Reads notes."],
  "windows line ends": [
    document("name: bad", "description: Reads notes.").replaceAll("\n", "\r\n"),
    "bad",
    "Reads notes.",
  ],
  "several lines": [
    document("name: bad", "description: >-", "  Reads", "  notes."),
    "bad",
    "Reads notes.",
  ],
  "a colon": [
    document("name: bad", "description: Reads (apps 2): notes."),
    "bad",
    "Reads (apps 2): notes.",
  ],
  "no name": [document("description: Reads notes."), "bad", "Reads notes."],
  "no name, several lines": [document("description: |", "  Reads notes."), "bad", "Reads notes."],
  "a field of another type": [
    document("name: bad", "description: Reads notes.", "license: 7"),
    "bad",
    "Reads notes.",
  ],
  "another name": [document("name: other", "description: Reads notes."), "other", "Reads notes."],
} as const;
const unreadable = {
  "no header": ["Follow it.", "it has no header between --- lines"],
  "an empty header": ["---\n---\n\nFollow it.", "it has no header between --- lines"],
  "a header that never ends": ["---\nname: bad\n", "it has no header between --- lines"],
  "no description": [document("name: bad"), "it has no description"],
  "a long description": [
    document("name: bad", `description: ${"d".repeat(1_035)}`),
    "its description has 1035 characters, and at most 1024 are allowed",
  ],
  "a long description over several lines": [
    document(
      "name: bad",
      "description: >-",
      ...Array.from({ length: 30 }, () => `  ${"d".repeat(40)}`),
    ),
    "its description has 1229 characters, and at most 1024 are allowed",
  ],
  "a name not allowed": [document("name: Not Allowed!", "description: Reads."), "its name is not"],
} as const;
const good = { "skills/good/SKILL.md": document("name: good", "description: Works.") };

tests(declarations, {
  "a-readable-skill-is-kept": property(
    {
      kept: Schema.Literals([
        "plain",
        "windows line ends",
        "several lines",
        "a colon",
        "no name",
        "no name, several lines",
        "a field of another type",
        "another name",
      ]),
      lost: Schema.Literals([
        "no header",
        "an empty header",
        "a header that never ends",
        "no description",
        "a long description",
        "a long description over several lines",
        "a name not allowed",
      ]),
    },
    ({ kept, lost }) =>
      Effect.gen(function* () {
        const [text, name, description] = readable[kept];
        const files = { "skills/bad/SKILL.md": text, "skills/bad/more.md": "More." };
        const read = yield* packagedSkills({ ...good, ...files, "index.ts": "" });
        expect(read.leftOut).toEqual([]);
        expect(read.skills).toEqual([
          {
            name: "good",
            description: "Works.",
            files: { "SKILL.md": good["skills/good/SKILL.md"] },
          },
          { name, description, files: { "SKILL.md": text, "more.md": "More." } },
        ]);

        const [broken, reason] = unreadable[lost];
        const partly = yield* packagedSkills({ ...good, "skills/bad/SKILL.md": broken });
        expect(partly.skills.map((skill) => skill.name)).toEqual(["good"]);
        expect(partly.leftOut).toHaveLength(1);
        expect(partly.leftOut[0]).toContain(`“skills/bad/SKILL.md”: ${reason}`);
      }),
  ),
  "a-large-header-is-not-parsed": property(
    {
      shape: Schema.Literals(["keys", "list", "flow"]),
      past: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200_000 })),
    },
    ({ shape, past }) =>
      Effect.gen(function* () {
        const filler = (size: number) =>
          ({
            keys: (length: number) =>
              Array.from(
                { length: Math.ceil(length / 8) },
                (_, key) => `k${String(key).padStart(5, "0")}: 1`,
              ).join("\n"),
            list: (length: number) => `a:\n${"  - b\n".repeat(Math.ceil(length / 6))}`,
            flow: (length: number) => `a: {${"b,".repeat(Math.ceil(length / 2))}}`,
          })[shape](size);
        const large = document("description: Reads.", filler(headerCharacters + past));
        const parsed: Array<number> = [];
        const alone = yield* packagedSkills({ ...good, "skills/bad/SKILL.md": large }, () =>
          Promise.resolve({
            parseDocument: (header: string) => {
              parsed.push(header.length);
              return { errors: [], toJS: () => ({ name: "good", description: "Works." }) } as never;
            },
          }),
        );
        expect(Math.max(...parsed)).toBeLessThanOrEqual(headerCharacters);
        expect(alone.skills.map((skill) => skill.name)).toEqual(["good"]);
        expect(alone.leftOut[0]).toContain(
          `“skills/bad/SKILL.md”: its header does not end within ${headerCharacters} characters`,
        );
      }),
  ),
  "headers-past-the-total-are-read-by-line": property(
    { more: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })) },
    ({ more }) =>
      Effect.gen(function* () {
        const padding = `pad: ${"p".repeat(8_000)}`;
        const parsed = Math.floor(headersTogether / 8_100);
        const several = (index: number) =>
          document(`name: skill-${index}`, padding, "description: >-", "  Reads", "  notes.");
        const files = Object.fromEntries(
          Array.from({ length: parsed + more }, (_, index) => [
            `skills/skill-${index}/SKILL.md`,
            several(index),
          ]),
        );
        const read = yield* packagedSkills({
          ...files,
          "skills/last/SKILL.md": document("name: last", padding, "description: Works."),
        });
        expect(read.leftOut).toHaveLength(more);
        for (const said of read.leftOut) expect(said).toContain("past which only one line is read");
        expect(
          read.skills.slice(0, parsed).every((skill) => skill.description === "Reads notes."),
        ).toBe(true);
        expect(read.skills.at(-1)).toMatchObject({ name: "last", description: "Works." });
      }),
    { runs: 5 },
  ),
  "a-failing-yaml-reader-fails-no-deploy": property(
    { fails: Schema.Literals(["to load", "to parse", "once read"]) },
    ({ fails }) =>
      Effect.gen(function* () {
        const read = yield* packagedSkills(
          {
            ...good,
            "skills/bad/SKILL.md": document("name: bad", "description: >-", "  Reads", "  notes."),
          },
          () =>
            fails === "to load"
              ? Promise.reject(new Error("The module is missing."))
              : Promise.resolve({
                  parseDocument: (header: string) => {
                    if (fails === "to parse") throw new Error("The parser failed.");
                    return {
                      errors: [],
                      toJS: () =>
                        header.includes("name: good")
                          ? { name: "good", description: "Works." }
                          : Object.defineProperty({}, "name", {
                              enumerable: true,
                              get: () => {
                                throw new Error("The value failed.");
                              },
                            }),
                    } as never;
                  },
                }),
        );
        expect(read.skills.map((skill) => skill.name)).toEqual(["good"]);
        expect(read.leftOut).toHaveLength(1);
        expect(read.leftOut[0]).toContain("“skills/bad/SKILL.md”: its header could not be read");
      }),
  ),
  "many-left-out-skills-stay-one-answer": property(
    { more: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 900 })) },
    ({ more }) =>
      Effect.gen(function* () {
        const files = Object.fromEntries(
          Array.from({ length: leftOutReasons + more }, (_, index) => [
            `skills/skill-${index}/SKILL.md`,
            "No header.",
          ]),
        );
        const { leftOut } = yield* packagedSkills({ ...good, ...files });
        expect(leftOut).toHaveLength(leftOutReasons + 1);
        expect(leftOut[0]).toContain(
          "“skills/skill-0/SKILL.md”: it has no header between --- lines",
        );
        expect(leftOut.at(-1)).toContain(
          `without ${more} more ${more === 1 ? "skill" : "skills"}: “skills/skill-20/SKILL.md”`,
        );
        expect(leftOut.join("").length).toBeLessThan(10_000);
      }),
  ),
  "a-line-never-takes-the-next-one": property(
    {
      ends: Schema.Literals(["\n", "\r\n"]),
      empty: Schema.Literals(["name", "description"]),
      below: Schema.Literals(["text", "a sign", "a sign and a blank line", "only a sign"]),
    },
    ({ ends, empty, below }) =>
      Effect.gen(function* () {
        const notYaml = "note: a: b";
        const several = {
          text: ["description:", "  Reads."],
          "a sign": ["description: >- # summary", "  Reads."],
          "a sign and a blank line": ["description: |", "", "  Reads."],
          "only a sign": ["description: >-", "author: somebody"],
        }[below];
        const header =
          empty === "name"
            ? ["name:", "description: Reads notes.", notYaml]
            : ["name: bad", "description:", "author: somebody", notYaml];
        const read = yield* packagedSkills({
          ...good,
          "skills/bad/SKILL.md": document(...header).replaceAll("\n", ends),
          "skills/several/SKILL.md": document("name: several", notYaml, ...several),
        });
        const names = empty === "name" ? ["good", "bad"] : ["good"];
        expect(read.skills.map((skill) => skill.name)).toEqual(names);
        expect(read.leftOut.at(-1)).toContain("“skills/several/SKILL.md”: its header could not be");
        if (empty === "description")
          expect(read.leftOut[0]).toContain("“skills/bad/SKILL.md”: it has no description");
      }),
  ),
});
