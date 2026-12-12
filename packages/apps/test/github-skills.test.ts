import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { fileSkill, githubSkills, type GitHubSkillOmission } from "../src/skills.ts";
import { skillCache } from "./skill-cache.ts";
import declarations from "./github-skills.verifies.ts";

const skillDocument = (name: string, optional = "") =>
  `\uFEFF---\nname: ${name}\ndescription: Example skill.\n${optional}---\n\nUse this skill.\n`;

const fixture = (
  directories: Readonly<Record<string, readonly string[]>>,
  raw: (path: string) => Response,
  parents: readonly string[] = [],
) => {
  const objects: Buffer[] = [];
  const object = (type: "commit" | "tree", content: Buffer) => {
    const header = [];
    let byte = (type === "commit" ? 0x10 : 0x20) | (content.length & 0x0f);
    for (let left = content.length >>> 4; left > 0; left >>>= 7) {
      header.push(byte | 0x80);
      byte = left & 0x7f;
    }
    objects.push(Buffer.concat([Buffer.from(header), Buffer.from([byte]), deflateSync(content)]));
    return createHash("sha1").update(`${type} ${content.length}\0`).update(content).digest();
  };
  const entry = (mode: string, name: string, id: Buffer) =>
    Buffer.concat([Buffer.from(`${mode} ${name}\0`), id]);
  let tree = object(
    "tree",
    Buffer.concat(
      Object.entries(directories).map(([name, files]) =>
        entry(
          "40000",
          name,
          object(
            "tree",
            Buffer.concat(files.map((file) => entry("100644", file, Buffer.alloc(20, 1)))),
          ),
        ),
      ),
    ),
  );
  for (const parent of parents.toReversed()) tree = object("tree", entry("40000", parent, tree));
  const ref = object("commit", Buffer.from(`tree ${tree.toString("hex")}\n`)).toString("hex");
  const header = Buffer.alloc(12);
  header.write("PACK");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(objects.length, 8);
  const pack = Buffer.concat([header, ...objects]);
  const band = Buffer.concat([Buffer.from([1]), pack, createHash("sha1").update(pack).digest()]);
  const packet = (body: Buffer) =>
    Buffer.concat([Buffer.from((body.length + 4).toString(16).padStart(4, "0")), body]);
  const treeResponse = Buffer.concat([
    packet(Buffer.from("packfile\n")),
    packet(band),
    Buffer.from("0000"),
  ]);
  const repo = "example/skills";
  const request = async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "github.com") return new Response(treeResponse);
    const base = `/${repo}/${ref}/`;
    if (url.hostname !== "raw.githubusercontent.com" || !url.pathname.startsWith(base))
      throw new Error(`Unexpected request to ${url.href}`);
    return raw(decodeURIComponent(url.pathname.slice(base.length)));
  };
  return { repo, ref, fetch: request as typeof globalThis.fetch };
};

const outcome = <A>(load: Promise<A>) =>
  Effect.promise(() =>
    load.then(
      (value) => ({ status: "loaded" as const, value }),
      (error: unknown) => ({ status: "failed" as const, error }),
    ),
  );

tests(declarations, {
  "frontmatter-compatibility": property(
    { list: Schema.Boolean },
    ({ list }) =>
      Effect.gen(function* () {
        const tools = list ? "allowed-tools:\n  - Read\n  - Grep\n" : "allowed-tools: Read Grep\n";
        const content = skillDocument(
          "demo",
          `${tools}metadata:\n  author: someone\n  openclaw:\n    requires:\n      bins: [tool]\n  install: [one, two]\n`,
        );
        const files = [{ path: "SKILL.md", content }];
        const result = yield* outcome(fileSkill(files));
        expect(result).toEqual({
          status: "loaded",
          value: {
            name: "demo",
            description: "Example skill.",
            "allowed-tools": "Read Grep",
            metadata: { author: "someone" },
            files,
          },
        });
      }),
    { runs: 4 },
  ),
  "large-catalog": property(
    { binaryByte: Schema.Literals([0, 255]) },
    ({ binaryByte }) =>
      Effect.gen(function* () {
        const content = skillDocument(
          "valid",
          "allowed-tools: [Read, Grep]\nmetadata:\n  author: someone\n  install: [one, two]\n",
        );
        const cache = yield* skillCache;
        const parents = ["a".repeat(220), "b".repeat(220)];
        const prefix = parents.join("/") + "/";
        const textFiles = Array.from({ length: 4994 }, (_, index) => `example-${index}.html`);
        const text = "é".repeat(2000);
        const final = "x".repeat(20_000_000 - 4000 * textFiles.length - Buffer.byteLength(content));
        let binaryChunks = 0;
        let binaryCancelled = false;
        const options = fixture(
          {
            invalid: ["SKILL.md", "companion.md"],
            valid: ["SKILL.md", ...textFiles, "remaining.txt", "audio.bin", "large.png"],
          },
          (fullPath) => {
            const path = fullPath.slice(prefix.length);
            if (path === "invalid/SKILL.md") return new Response("Missing frontmatter");
            if (path === "valid/SKILL.md") return new Response(content);
            if (path.startsWith("valid/example-")) return new Response(text);
            if (path === "valid/remaining.txt") return new Response(final);
            if (path === "valid/large.png")
              return new Response(null, { headers: { "content-length": "30000000" } });
            if (path === "valid/audio.bin")
              return new Response(
                new ReadableStream({
                  pull(controller) {
                    binaryChunks++;
                    controller.enqueue(new Uint8Array(32_768).fill(binaryByte));
                    if (binaryChunks === 1000) controller.close();
                  },
                  cancel() {
                    binaryCancelled = true;
                  },
                }),
              );
            throw new Error(`Unexpected file request for ${path}`);
          },
          parents,
        );
        const omissions: GitHubSkillOmission[] = [];
        const result = yield* outcome(
          githubSkills({
            ...options,
            cache: cache(),
            onOmission: (omission) => omissions.push(omission),
          }),
        );
        expect(result).toMatchObject({ status: "loaded" });
        if (result.status !== "loaded") return;
        expect(result.value.map((skill) => skill.name)).toEqual(["valid"]);
        const [skill] = result.value;
        expect(skill).toMatchObject({
          metadata: { author: "someone" },
          "allowed-tools": "Read Grep",
        });
        expect(skill?.files[0]).toEqual({ path: "SKILL.md", content });
        expect(skill?.files.map(({ path }) => path)).toEqual([
          "SKILL.md",
          ...textFiles,
          "remaining.txt",
        ]);
        expect(
          skill?.files.reduce((bytes, { content }) => bytes + Buffer.byteLength(content), 0),
        ).toBe(20_000_000);
        expect(omissions).toHaveLength(3);
        expect(omissions).toEqual(
          expect.arrayContaining([
            { path: prefix + "invalid/SKILL.md", reason: "document", detail: "frontmatter" },
            { path: prefix + "valid/audio.bin", reason: "encoding" },
            { path: prefix + "valid/large.png", reason: "limit" },
          ]),
        );
        expect(binaryCancelled).toBe(true);
        expect(binaryChunks).toBeLessThan(4);
      }),
    { runs: 2 },
  ),
  "transfer-budget": property(
    { binaryByte: Schema.Literals([0, 255]) },
    ({ binaryByte }) =>
      Effect.gen(function* () {
        const cache = yield* skillCache;
        const content = skillDocument("demo");
        const binary = new Uint8Array(2_000_000).fill(65);
        binary[binary.length - 1] = binaryByte;
        const files = Array.from({ length: 10 }, (_, i) => [i + ".txt", i + ".bin"]).flat();
        const options = fixture({ demo: ["SKILL.md", ...files] }, (path) => {
          if (path === "demo/SKILL.md") return new Response(content);
          if (path.endsWith(".bin")) return new Response(binary);
          return new Response(
            "x".repeat(2_000_000 - (path === "demo/0.txt" ? Buffer.byteLength(content) : 0)),
          );
        });
        for (const input of [options, { ...options, cache: cache() }]) {
          expect(yield* outcome(githubSkills(input))).toMatchObject({
            status: "failed",
            error: { reason: "limit" },
          });
        }
      }),
    { runs: 1 },
  ),
  "load-errors": property(
    { status: Schema.Literals([429, 503]) },
    ({ status }) =>
      Effect.gen(function* () {
        const invalid = yield* outcome(
          githubSkills(
            fixture({ broken: ["SKILL.md", "not-read.txt"] }, (path) => {
              if (path === "broken/SKILL.md") return new Response(skillDocument("wrong-name"));
              throw new Error(`Unexpected file request for ${path}`);
            }),
          ),
        );
        expect(invalid).toMatchObject({
          status: "failed",
          error: {
            _tag: "SkillLoadFailed",
            reason: "document",
            message: expect.stringContaining("broken/SKILL.md"),
          },
        });

        const binary = yield* outcome(
          githubSkills(
            fixture({ broken: ["SKILL.md"] }, () => new Response(new Uint8Array([255]))),
          ),
        );
        expect(binary).toMatchObject({
          status: "failed",
          error: { reason: "encoding", message: expect.stringContaining("broken/SKILL.md") },
        });

        const transport = yield* outcome(
          githubSkills(
            fixture({ good: ["SKILL.md", "resource.txt"] }, (path) =>
              path === "good/SKILL.md"
                ? new Response(skillDocument("good"))
                : new Response("refused", { status }),
            ),
          ),
        );
        expect(transport).toMatchObject({
          status: "failed",
          error: {
            _tag: "SkillLoadFailed",
            reason: status === 429 ? "rate_limited" : "request",
            status,
          },
        });
      }),
    { runs: 4 },
  ),
});
