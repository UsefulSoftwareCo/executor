import { loadedCodeLimitBytes } from "../contracts/limits.ts";

const encoder = new TextEncoder();

export const codeBytes = (modules: Readonly<Record<string, unknown>>): number =>
  Object.values(modules).reduce<number>(
    (total, module) =>
      total + encoder.encode(typeof module === "string" ? module : JSON.stringify(module)).length,
    0,
  );

export const codeTooLarge = (
  modules: Readonly<Record<string, unknown>>,
  limit = loadedCodeLimitBytes,
): string | undefined => {
  const bytes = codeBytes(modules);
  return bytes <= limit
    ? undefined
    : `The app's built code is ${bytes} bytes; a loaded Worker may be at most ${limit} bytes (64 MiB). Move large data out of the code, into files or the database.`;
};
