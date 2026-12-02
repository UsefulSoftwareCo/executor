import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

export const useStandIns = (reference: string) => {
  const replaced = new Map([
    ["apps/framework-reference.json", pathToFileURL(reference).href],
    ["@executor-js/local-web/server", new URL("./dashboard-stand-in.ts", import.meta.url).href],
  ]);
  registerHooks({
    resolve: (specifier, context, next) => {
      const url = replaced.get(specifier);
      return url === undefined ? next(specifier, context) : { url, shortCircuit: true };
    },
  });
};
