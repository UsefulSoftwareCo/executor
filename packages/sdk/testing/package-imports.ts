import { Effect } from "effect";
import { build, type Plugin } from "esbuild";
import { packageImports } from "../src/package-imports.ts";

const files: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({ imports: { "#name": "./app.js" } }),
  "node_modules/pkg/package.json": JSON.stringify({
    imports: {
      "#name": "./pkg.js",
      "#gone": "./gone.js",
      "#refused": "refused-package",
      "#node": { node: "./pkg.js" },
    },
  }),
  "node_modules/pkg/pkg.js": `export const name = "pkg";`,
  "node_modules/pkg/esm/package.json": JSON.stringify({ imports: { "#name": "./own.js" } }),
  "node_modules/pkg/esm/index.js": `export { name } from "#name";`,
  "node_modules/pkg/esm/own.js": `export const name = "nested";`,
  "node_modules/@scope/bare/index.js": `export { name } from "#name";`,
};

const memory: Plugin = {
  name: "memory",
  setup(compiler) {
    compiler.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind === "entry-point") return { path: args.path, namespace: "memory" };
      if (args.path === "refused-package")
        return { errors: [{ text: "The build refuses refused-package." }] };
      const path = new URL(args.path, `file://${args.resolveDir}/`).pathname.slice(1);
      return args.path.startsWith(".") && files[path] !== undefined
        ? { path, namespace: "memory" }
        : { path: args.path, external: true };
    });
  },
};

export const bundlePackageFile = (path: string, contents: string) =>
  Effect.promise(() =>
    build({
      entryPoints: [path],
      bundle: true,
      write: false,
      format: "esm",
      logLevel: "silent",
      outfile: "out.js",
      plugins: [
        packageImports((file) => files[file] ?? null),
        memory,
        {
          name: "contents",
          setup: (compiler) =>
            compiler.onLoad({ filter: /.*/, namespace: "memory" }, (args) => ({
              contents: (args.path === path ? contents : files[args.path]) ?? "",
              loader: args.path.endsWith(".css") ? "css" : "js",
              resolveDir: `/${args.path.split("/").slice(0, -1).join("/")}`,
            })),
        },
      ],
    }).then((result) => result.outputFiles[0]?.text ?? "", String),
  );
