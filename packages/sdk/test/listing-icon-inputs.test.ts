import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { SourceFiles } from "../src/contracts/source.ts";
import { sameIconInputs } from "../src/implementation/listing-icon.ts";
import declarations from "./listing-icon-inputs.verifies.ts";

const Words = Schema.String.check(Schema.isMaxLength(40));

const source = (input: {
  readonly manifest: Record<string, unknown>;
  readonly icon: string;
  readonly readme?: string;
  readonly nestedReadme?: string;
  readonly publicFile?: string;
}): SourceFiles => [
  { path: "package.json", content: JSON.stringify(input.manifest, null, 2) },
  { path: "index.ts", content: 'export { icons } from "./icon.ts";\n' },
  { path: "icon.ts", content: input.icon },
  ...(input.readme === undefined ? [] : [{ path: "README.md", content: input.readme }]),
  ...(input.nestedReadme === undefined
    ? []
    : [{ path: "docs/README.md", content: input.nestedReadme }]),
  ...(input.publicFile === undefined
    ? []
    : [{ path: "ui/public/logo.txt", content: input.publicFile }]),
];

tests(declarations, {
  "only-listing-words-are-ignored": property(
    {
      before: Words,
      after: Words,
      icon: Words,
      changed: Words,
    },
    ({ before, after, icon, changed }) =>
      Effect.sync(() => {
        const deployed = source({
          manifest: {
            name: "notes",
            type: "module",
            executor: { model: "tools" },
            dependencies: { apps: "0.0.1" },
          },
          icon,
          readme: before,
          nestedReadme: "kept",
          publicFile: before,
        });
        const listed = source({
          manifest: {
            dependencies: { apps: "0.0.1" },
            executor: { title: after === "" ? "Notes" : after, model: "tools" },
            description: after,
            name: "@acme.executor.community/notes",
            type: "module",
          },
          icon,
          readme: after,
          nestedReadme: "kept",
          publicFile: after,
        });
        expect(sameIconInputs(deployed, listed)).toBe(true);
        expect(
          sameIconInputs(
            source({ manifest: { name: "notes" }, icon }),
            source({ manifest: { name: "notes", executor: {} }, icon }),
          ),
        ).toBe(true);

        const differs = changed === icon ? `${changed}!` : changed;
        const variants: ReadonlyArray<SourceFiles> = [
          source({
            manifest: { name: "notes", type: "module", executor: { model: "tools" } },
            icon: differs,
            readme: before,
            nestedReadme: "kept",
          }),
          source({
            manifest: { name: "notes", type: "commonjs", executor: { model: "tools" } },
            icon,
            readme: before,
            nestedReadme: "kept",
          }),
          source({
            manifest: { name: "notes", type: "module", executor: { model: "pages" } },
            icon,
            readme: before,
            nestedReadme: "kept",
          }),
          source({
            manifest: { name: "notes", type: "module", executor: { model: "tools" } },
            icon,
            readme: before,
            nestedReadme: `${differs}.`,
          }),
          source({
            manifest: { name: "notes", type: "module", executor: { model: "tools" } },
            icon,
            readme: before,
          }),
        ];
        const base = source({
          manifest: { name: "notes", type: "module", executor: { model: "tools" } },
          icon,
          readme: before,
          nestedReadme: "kept",
        });
        for (const variant of variants) {
          expect(sameIconInputs(base, variant)).toBe(false);
          expect(sameIconInputs(variant, base)).toBe(false);
        }
      }),
  ),
});
