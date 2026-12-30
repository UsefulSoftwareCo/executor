import { expect } from "@effect/vitest";
import { property, serveNpmTarball, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  buildNewFormatApp,
  buildSharedVendorSet,
  testAppFiles,
} from "../testing/new-format-build.ts";
import declarations from "./package-imports.verifies.ts";

const targets = {
  "#target": { node: "./node.js", workerd: "./workerd.js", default: "./other.js" },
  "#mode": { production: "./production.js", default: "./development.js" },
};
const targetFiles = (name: string) => ({
  "index.js": `import { target } from "#target";
import { mode } from "#mode";
export const describe = () => ["${name}", target, mode].join(" ");`,
  "node.js": `export { EOL as target } from "node:os";`,
  "workerd.js": `export const target = "${name}-workerd";`,
  "other.js": `export const target = "${name}-other";`,
  "production.js": `export const mode = "${name}-production";`,
  "development.js": `export const mode = "${name}-development";`,
});

const app = (page: string) => {
  const notes = testAppFiles("preview-notes");
  const manifest = JSON.parse(notes["package.json"] ?? "") as {
    readonly dependencies: Record<string, string>;
  };
  return {
    ...notes,
    "package.json": JSON.stringify({
      ...manifest,
      dependencies: { ...manifest.dependencies, mapped: "1.0.0" },
      imports: { "#own": "./lib/own.ts", "#react": "react" },
    }),
    "index.ts": `import { describe } from "mapped";
import { own } from "#own";
console.log(describe(), own);
${notes["index.ts"]}`,
    "lib/own.ts": `export const own: string = "own-value";`,
    "ui/src/main.tsx": `${page}
${notes["ui/src/main.tsx"]}`,
  };
};

const text = (files: ReadonlyArray<{ readonly base64: string }>) =>
  files.map((file) => Buffer.from(file.base64, "base64").toString()).join("\n");

tests(declarations, {
  "server-page-and-preview": property(
    {},
    () =>
      Effect.gen(function* () {
        const tarball = yield* serveNpmTarball({
          "package.json": JSON.stringify({
            name: "mapped",
            version: "1.0.0",
            type: "module",
            exports: "./index.js",
            imports: targets,
          }),
          ...targetFiles("mapped"),
        });
        const options = {
          registry: new URL(tarball).origin,
          pagePackages: {
            shipped: {
              manifest: {
                name: "shipped",
                type: "module",
                exports: "./index.js",
                imports: targets,
              },
              files: targetFiles("shipped"),
            },
          },
        };
        const built = yield* Effect.promise(() =>
          buildNewFormatApp(
            app(`import { describe } from "mapped";
import { describe as shipped } from "shipped";
import { own } from "#own";
import { version } from "#react";
console.log(describe(), shipped(), own, version);`),
            options,
          ),
        );
        if (!built.ok) return expect.unreachable(built.error.message);
        expect(built.value.warnings).toBeUndefined();
        const server = JSON.stringify(built.value.modules);
        expect(server).toContain("mapped-workerd");
        expect(server).toContain("mapped-production");
        expect(server).toContain("own-value");
        for (const files of [built.value.page?.files, built.value.preview?.files]) {
          const code = text(files ?? []);
          for (const expected of [
            "mapped-other",
            "mapped-production",
            "shipped-other",
            "shipped-production",
            "own-value",
          ])
            expect(code).toContain(expected);
          expect(code).not.toMatch(/["']#(?:target|mode|own|react)["']/u);
        }
        const refused = yield* Effect.promise(() =>
          buildNewFormatApp(app(`import "#missing";`), options),
        );
        expect(refused.ok ? "built" : refused.error.message).toContain(
          '"#missing" is not defined in the imports of package.json.',
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "vendor-set": property(
    {},
    () =>
      Effect.gen(function* () {
        const files = (imports: Readonly<Record<string, unknown>>, extra: string) => ({
          "index.ts": "export const target = 'the app';",
          "node_modules/shared/package.json": JSON.stringify({
            name: "shared",
            type: "module",
            exports: { ".": "./index.js" },
            imports,
          }),
          ...Object.fromEntries(
            Object.entries(targetFiles("shared")).map(([file, content]) => [
              `node_modules/shared/${file}`,
              file === "index.js" ? `${content}\n${extra}` : content,
            ]),
          ),
        });
        const shared = (imports: Readonly<Record<string, unknown>>, extra = "") =>
          Effect.promise(() =>
            buildSharedVendorSet(files(imports, extra), ["shared"]).then(
              (modules) => modules.shared,
              String,
            ),
          );
        const built = yield* shared(targets);
        expect(built).toContain("shared-workerd");
        expect(built).toContain("shared-production");
        const optional = yield* shared({ ...targets, "#mode": null });
        expect(optional).toContain('"#mode" is not defined');
        expect(yield* shared(targets, `import("#optional").catch(() => {});`)).toContain(
          'import("#optional")',
        );
        const escaped = yield* shared({ ...targets, "#target": "../../index.ts" });
        expect(escaped).toContain('points to "../../index.ts"');
      }),
    { runs: 1 },
  ),
});
