import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { docsEntries } from "../src/implementation/surface/sites.ts";
import declarations from "./surface-sites.verifies.ts";

const names = ["cli", "mcp", "skills", "changelog", "apps", "tools"] as const;
const index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: names.length - 1 }));

tests(declarations, {
  "generated-docs-pages-listed-from-their-manifest": property(
    {
      written: Schema.Array(index).check(Schema.isMaxLength(6)),
      generated: Schema.Array(index).check(Schema.isMaxLength(6)),
      left: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(6, 6)),
      nested: Schema.Boolean,
    },
    ({ written, generated, left, nested }) =>
      Effect.sync(() => {
        const pages = [...new Set(generated)].map((at) => `/reference/${names[at]}`);
        const content = [...new Set(written)].map((at) => `guides/${names[at]}.mdx`);
        const copies = pages
          .filter((_, at) => left[at] === true)
          .map((page) => (nested ? `${page.slice(1)}/index.md` : `${page.slice(1)}.md`));
        const publicFiles = ["favicon.png"];
        const clean = docsEntries({ content, publicFiles, generated: pages });
        const built = docsEntries({
          content: [...content, ...copies],
          publicFiles,
          generated: pages,
        });
        expect(built).toEqual(clean);
        for (const page of pages)
          expect(clean.filter((entry) => entry.route === `/docs${page}`)).toEqual([
            { route: `/docs${page}`, source: "generated reference/pages.json" },
          ]);
        expect(clean.filter((entry) => entry.source.startsWith("file content/"))).toHaveLength(
          content.length,
        );
        expect(clean).toContainEqual({
          route: "/docs/favicon.png",
          source: "file public/favicon.png",
        });
      }),
  ),
});
