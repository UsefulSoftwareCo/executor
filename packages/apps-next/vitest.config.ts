import path from "node:path";
import { defineConfig } from "vitest/config";

const src = path.resolve(import.meta.dirname, "src");

export default defineConfig({
  plugins: [
    {
      name: "apps-text-modules",
      transform(code, id) {
        if (id.endsWith(".md"))
          return { code: `export default ${JSON.stringify(code)};`, map: null };
        return undefined;
      },
    },
  ],
  resolve: {
    alias: [
      { find: /^apps$/u, replacement: path.join(src, "index.ts") },
      { find: /^apps\/graphql$/u, replacement: path.join(src, "graphql", "index.ts") },
      { find: /^apps\/skills$/u, replacement: path.join(src, "skills", "index.ts") },
      { find: /^apps\/preview$/u, replacement: path.join(src, "preview", "index.ts") },
      { find: /^apps\/(.*)$/u, replacement: path.join(src, "$1.ts") },
    ],
  },
  test: {
    include: [
      "example/**/*.test.ts",
      "template/**/*.test.ts",
      "skills/**/samples/**/*.test.ts",
      "test-apps/**/*.test.ts",
      "testing/*.test.ts",
    ],
    testTimeout: 30_000,
  },
});
