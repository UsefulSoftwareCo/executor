import type { InMemoryFileSystem } from "@cloudflare/worker-bundler";
import type { Plugin } from "esbuild";
import { imports } from "resolve.exports";

const scopeOf = (files: Pick<InMemoryFileSystem, "read">, directory: string) => {
  const parts = directory.split("/").filter((part) => part !== "");
  for (;;) {
    const root = parts.join("/");
    const manifest = files.read(root === "" ? "package.json" : `${root}/package.json`);
    if (manifest !== null) return { root, manifest };
    if (parts.length === 0 || parts.at(-2) === "node_modules") return undefined;
    parts.pop();
  }
};

export const packageImports = (files: Pick<InMemoryFileSystem, "read">): Plugin => ({
  name: "executor-package-imports",
  setup(build) {
    build.onResolve({ filter: /^#/ }, async (args) => {
      const scope = scopeOf(files, args.resolveDir);
      if (scope === undefined) return undefined;
      let target: string | undefined;
      try {
        target = imports(JSON.parse(scope.manifest), args.path, {
          conditions: [
            args.kind === "import-rule" ? "style" : "import",
            "production",
            ...(build.initialOptions.conditions ?? []),
          ],
          unsafe: true,
        })?.[0];
      } catch (cause) {
        return { errors: [{ text: cause instanceof Error ? cause.message : String(cause) }] };
      }
      if (target === undefined || target.startsWith("#")) return undefined;
      const found = await build.resolve(target, {
        kind: args.kind,
        importer: `${scope.root === "" ? "" : `${scope.root}/`}package.json`,
        namespace: args.namespace,
        resolveDir: `/${scope.root}`,
        pluginData: args.pluginData,
        with: args.with,
      });
      if (found.errors.length > 0) return { errors: found.errors };
      return {
        path: found.path,
        namespace: found.namespace,
        external: found.external,
        sideEffects: found.sideEffects,
        suffix: found.suffix,
        pluginData: found.pluginData,
        warnings: found.warnings,
      };
    });
  },
});
