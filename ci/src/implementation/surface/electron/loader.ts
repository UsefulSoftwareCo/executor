const fake = new URL("./fake-electron.ts", import.meta.url).href;

export const resolve = (
  specifier: string,
  context: unknown,
  next: (specifier: string, context: unknown) => unknown,
) => (specifier === "electron" ? { url: fake, shortCircuit: true } : next(specifier, context));
