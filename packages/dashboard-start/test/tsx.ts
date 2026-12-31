import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript-5";

// external: The test runner loads modules with Node, which strips TS but cannot load JSX.
export const withTsx = async <A>(load: () => Promise<A>): Promise<A> => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (!url.endsWith(".tsx")) return next(url, context);
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText;
      // external: Vite defines import.meta.env in a built page; under Node the document shell needs it.
      return { shortCircuit: true, format: "module", source: `import.meta.env ??= {};\n${source}` };
    },
  });
  try {
    return await load();
  } finally {
    hooks.deregister();
  }
};
