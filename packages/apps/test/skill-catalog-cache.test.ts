import { createCipheriv, createHash } from "node:crypto";
import { expect } from "@effect/vitest";
import { cacheLimits } from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { wellKnownSkills } from "../src/skills.ts";
import { skillCache } from "./skill-cache.ts";
import declarations from "./skill-catalog-cache.verifies.ts";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

const roundTrip = (files: number, minimumBytes: number) =>
  property(
    { key: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })) },
    ({ key }) =>
      Effect.gen(function* () {
        const cache = yield* skillCache;
        const metadata = { name: "large", description: "Skill with text references." };
        const document = `---\nname: ${metadata.name}\ndescription: ${metadata.description}\n---\n\nRead the references.\n`;
        const cipher = createCipheriv("aes-256-ctr", Buffer.alloc(32, key), Buffer.alloc(16));
        const plaintext = Buffer.alloc(120_000);
        const escapingSample = '\n\r\t\\" café 😀\n';
        const expected = [
          { path: "SKILL.md", content: document },
          ...Array.from({ length: files }, (_, i) => ({
            path: `references/file-${i}.txt`,
            content: cipher.update(plaintext).toString("base64") + escapingSample,
          })),
        ];
        expect(
          expected.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
        ).toBeGreaterThan(minimumBytes);
        const fileBodies = new Map(
          expected.map(({ path, content }) => [`/large/${path}`, content]),
        );
        const index = JSON.stringify({
          skills: [
            { name: metadata.name, version: "published", files: expected.map(({ path }) => path) },
          ],
        });
        const url = "https://skills.invalid/index.json";
        let requests = 0;
        const fetch = (async (input) => {
          requests++;
          const { pathname } = new URL(input instanceof Request ? input.url : input);
          const body = pathname === "/index.json" ? index : fileBodies.get(pathname);
          return new Response(body, { status: body === undefined ? 404 : 200 });
        }) satisfies typeof globalThis.fetch;
        const expectedDigest = digest([{ ...metadata, files: expected }]);
        const load = (fetch: typeof globalThis.fetch) =>
          Effect.promise(() =>
            wellKnownSkills({ url, cache: cache(), fetch }).then(
              (skills) => ({ digest: digest(skills) }),
              (error: unknown) => ({ error }),
            ),
          );
        expect(yield* load(fetch)).toEqual({ digest: expectedDigest });
        expect(requests).toBe(expected.length + 2);
        const offline = (() => {
          requests++;
          return Promise.reject(new Error("The fresh catalog should not use the network"));
        }) satisfies typeof globalThis.fetch;
        expect(yield* load(offline)).toEqual({ digest: expectedDigest });
        expect(requests).toBe(expected.length + 2);
      }),
    { seed: 2678, runs: 1 },
  );

tests(declarations, {
  "oversized-entry": roundTrip(20, cacheLimits.entryBytes),
  "oversized-batch": roundTrip(120, cacheLimits.batchBytes),
});
