import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { packageImport } from "../src/package-imports.ts";
import { bundlePackageFile } from "../testing/package-imports.ts";
import declarations from "./package-imports.verifies.ts";

const mapped = (
  imports: unknown,
  specifier: string,
  conditions: ReadonlyArray<string> = ["import", "workerd"],
) => {
  const found = packageImport(
    (path) => (path === "node_modules/pkg/package.json" ? JSON.stringify({ imports }) : null),
    "node_modules/pkg/lib/index.js",
    specifier,
    conditions,
  );
  return "problem" in found ? found.problem : found.target;
};

const undefinedName = (specifier: string) =>
  `"${specifier}" is not defined in the imports of node_modules/pkg/package.json.`;

tests(declarations, {
  "resolves-like-node": property(
    {},
    () =>
      Effect.gen(function* () {
        const imports = {
          "#exact": "./exact.js",
          "#nested": {
            workerd: { deno: "./deno.js" },
            require: "./require.cjs",
            default: "./default.js",
          },
          "#first": { import: "./import.js", workerd: "./workerd.js" },
          "#blocked": { workerd: null, default: "./default.js" },
          "#list": ["../outside.js", { deno: "./deno.js" }, "./list.js"],
          "#w/*": "./w/*.js",
          "#w/deep/*.js": "./deep/*/*.js",
          "#w/private/*": null,
          "#a.b/*": "./dots/*.js",
          "#package": "other/sub",
          "#builtin": "node:path",
        };
        expect(mapped(imports, "#exact")).toBe("./exact.js");
        expect(mapped(imports, "#nested")).toBe("./default.js");
        expect(mapped(imports, "#nested", ["require"])).toBe("./require.cjs");
        expect(mapped(imports, "#first", ["workerd", "import"])).toBe("./import.js");
        expect(mapped(imports, "#blocked")).toBe(
          '"#blocked" in the imports of node_modules/pkg/package.json has no target for this build.',
        );
        expect(mapped(imports, "#list")).toBe("./list.js");
        expect(mapped(imports, "#w/a/b")).toBe("./w/a/b.js");
        expect(mapped(imports, "#w/$&")).toBe("./w/$&.js");
        expect(mapped(imports, "#w/deep/x.js")).toBe("./deep/x/x.js");
        expect(mapped({ "#x": "./*.js" }, "#x")).toBe("./*.js");
        expect(mapped(imports, "#package")).toBe("other/sub");
        expect(mapped(imports, "#builtin")).toBe("node:path");
        for (const name of ["#", "#w/"])
          expect(mapped({ ...imports, [name]: "./exact.js" }, name)).toBe(
            `"${name}" is not a name a package.json can map.`,
          );
        expect(mapped({ "#x": { workerd: [], default: "./x.js" } }, "#x")).toContain("no target");
        expect(mapped({ "#x": ["../x.js", { deno: "./x.js" }] }, "#x")).toContain('"../x.js"');
        expect(mapped({ "#x": { workerd: 1, default: "./x.js" } }, "#x")).toContain('to "1"');
        for (const name of ["#w/private/x", "#aXb/c", "#none", "#toString"])
          expect(mapped(imports, name)).toBe(undefinedName(name));
        expect(mapped(undefined, "#exact")).toBe(undefinedName("#exact"));

        expect(
          yield* bundlePackageFile("node_modules/pkg/index.js", `export { name } from "#name";`),
        ).toContain('"pkg"');
        expect(
          yield* bundlePackageFile(
            "node_modules/pkg/esm/index.js",
            `export { name } from "#name";`,
          ),
        ).toContain('"nested"');
        expect(
          yield* bundlePackageFile(
            "node_modules/@scope/bare/index.js",
            `export { name } from "#name";`,
          ),
        ).toContain('"#name" has no package.json to map it');
      }),
    { runs: 1 },
  ),
  "stays-in-the-package": property(
    {},
    () =>
      Effect.sync(() => {
        for (const target of [
          "../other/index.js",
          "./../other/index.js",
          "./lib/../../../index.ts",
          "./%2e%2e/other/index.js",
          "./lib%2f..%2f..%2findex.ts",
          "./lib\\..\\..\\index.ts",
          "./node_modules/hidden/index.js",
          "other/../../index.ts",
          "/index.ts",
          "\\index.ts",
          "https://example.com/index.js",
          "file:///etc/passwd",
          "data:text/javascript,1",
          "./a\\b.js",
          "",
          "#other",
        ])
          expect(mapped({ "#name": target }, "#name")).toContain(`points to "${target}"`);
        for (const [target, name] of [
          ["*index.ts", "#w//"],
          ["*", "#w//index.ts"],
          ["*a", "#w/#"],
          ["*", "#w/https://example.com/index.js"],
          ["./node_*/x.js", "#w/modules"],
        ] as const)
          expect(mapped({ "#w/*": target }, name)).toMatch(/points to|not a name/u);
        for (const target of ["./w/*.js", "other/*", "./fixed.js"])
          for (const star of ["../../../index", "%2e%2e/index", "node_modules/x", "..", "a\\b"])
            expect(mapped({ "#w/*": target }, `#w/${star}`)).toContain(`with "${star}"`);
      }),
    { runs: 1 },
  ),
  "refuses-only-imports-that-run": property(
    {},
    () =>
      Effect.gen(function* () {
        const index = "node_modules/pkg/index.js";
        expect(yield* bundlePackageFile(index, `import "#none";`)).toContain(
          undefinedName("#none"),
        );
        expect(yield* bundlePackageFile(index, `import "#node";`)).toContain(
          "has no target for this build",
        );
        expect(yield* bundlePackageFile(index, `import "#gone";`)).toContain(
          'points to "./gone.js", which is not a file of the package',
        );
        expect(yield* bundlePackageFile(index, `import("#refused").catch(() => {});`)).toContain(
          "The build refuses refused-package.",
        );
        for (const name of ["#none", "#node", "#gone"]) {
          expect(yield* bundlePackageFile(index, `import("${name}").catch(() => {});`)).toContain(
            `import("${name}")`,
          );
          expect(yield* bundlePackageFile(index, `try { require("${name}"); } catch {}`)).toContain(
            `("${name}")`,
          );
        }
        expect(
          yield* bundlePackageFile(
            "node_modules/pkg/index.css",
            `p { fill: url(#name); mask: url("#none"); }`,
          ),
        ).toMatch(/url\(#name\)[\s\S]*#none/u);
      }),
    { runs: 1 },
  ),
});
