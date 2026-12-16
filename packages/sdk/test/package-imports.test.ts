import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { resolvePackageImport } from "../src/implementation/package-imports.ts";
import declarations from "./package-imports.verifies.ts";

const files = (entries: Record<string, string>) => ({
  read: (path: string) => entries[path] ?? null,
});

const conditions = (production: boolean) =>
  production ? ["production", "browser", "import"] : ["browser", "import"];

tests(declarations, {
  "browser-build-resolves-package-imports": property(
    {
      production: Schema.Boolean,
      feature: Schema.Literals(["feature", "history", "syntax"]),
    },
    ({ production, feature }) =>
      Effect.sync(() => {
        const root = files({
          "package.json": JSON.stringify({
            imports: {
              "#app": "./src/app.js",
              "#cond": { production: "./src/prod.js", default: "./src/default.js" },
              "#internal/*": "./src/internal/*.js",
              "#pair/*": "./src/*/*.js",
              "#fallback": ["not-relative.js", "./src/app.js"],
              "#escape": "./../outside.js",
              "#missing": "./src/missing.js",
              "#blocked": null,
            },
          }),
          "src/app.js": "app",
          "src/prod.js": "prod",
          "src/default.js": "default",
          [`src/internal/${feature}.js`]: feature,
          [`src/${feature}/${feature}.js`]: feature,
        });
        const resolvedConditions = conditions(production);

        expect(resolvePackageImport(root, "#app", "ui/main.ts", resolvedConditions)).toBe(
          "src/app.js",
        );
        expect(resolvePackageImport(root, "#cond", "ui/main.ts", resolvedConditions)).toBe(
          production ? "src/prod.js" : "src/default.js",
        );
        expect(
          resolvePackageImport(root, `#internal/${feature}`, "ui/main.ts", resolvedConditions),
        ).toBe(`src/internal/${feature}.js`);
        expect(
          resolvePackageImport(root, `#pair/${feature}`, "ui/main.ts", resolvedConditions),
        ).toBe(`src/${feature}/${feature}.js`);
        expect(resolvePackageImport(root, "#fallback", "ui/main.ts", resolvedConditions)).toBe(
          "src/app.js",
        );
        expect(
          resolvePackageImport(root, "#escape", "ui/main.ts", resolvedConditions),
        ).toBeUndefined();
        expect(
          resolvePackageImport(root, "#missing", "ui/main.ts", resolvedConditions),
        ).toBeUndefined();
        expect(
          resolvePackageImport(root, "#unknown", "ui/main.ts", resolvedConditions),
        ).toBeUndefined();
        expect(
          resolvePackageImport(root, "#blocked", "ui/main.ts", resolvedConditions),
        ).toBeUndefined();
        expect(resolvePackageImport(root, "#", "ui/main.ts", resolvedConditions)).toBeUndefined();
        expect(
          resolvePackageImport(root, "#/ui/dev", "ui/main.ts", resolvedConditions),
        ).toBeUndefined();

        const effect = files({
          "node_modules/effect/package.json": JSON.stringify({
            imports: {
              "#ui/dev": {
                production: "./dist/ui/internal/devOff.js",
                default: "./dist/ui/internal/devOn.js",
              },
              "#ui/hot": {
                production: "./dist/ui/html/internal/hotOff.js",
                default: "./dist/ui/html/internal/hotOn.js",
              },
            },
          }),
          "node_modules/effect/dist/ui/internal/devOff.js": "devOff",
          "node_modules/effect/dist/ui/internal/devOn.js": "devOn",
          "node_modules/effect/dist/ui/html/internal/hotOff.js": "hotOff",
          "node_modules/effect/dist/ui/html/internal/hotOn.js": "hotOn",
        });
        expect(
          resolvePackageImport(
            effect,
            "#ui/dev",
            "node_modules/effect/dist/ui/internal/kernel.js",
            resolvedConditions,
          ),
        ).toBe(
          production
            ? "node_modules/effect/dist/ui/internal/devOff.js"
            : "node_modules/effect/dist/ui/internal/devOn.js",
        );
        expect(
          resolvePackageImport(
            effect,
            "#ui/hot",
            "node_modules/effect/dist/ui/html/BrowserHost.js",
            resolvedConditions,
          ),
        ).toBe(
          production
            ? "node_modules/effect/dist/ui/html/internal/hotOff.js"
            : "node_modules/effect/dist/ui/html/internal/hotOn.js",
        );

        const nested = files({
          "package.json": JSON.stringify({ imports: { "#outer": "./outer.js" } }),
          "outer.js": "outer",
          "node_modules/nested/package.json": JSON.stringify({ name: "nested" }),
          "node_modules/nested/src/file.js": "file",
        });
        expect(
          resolvePackageImport(
            nested,
            "#outer",
            "node_modules/nested/src/file.js",
            resolvedConditions,
          ),
        ).toBeUndefined();
      }),
  ),
});
