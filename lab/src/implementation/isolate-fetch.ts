import { Effect } from "effect";

type Fetch = typeof globalThis.fetch;

const evaluations = { count: 0 };

export const isolateFetch = (code: string, platform: Fetch) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const original = globalThis.fetch;
      globalThis.fetch = platform;
      evaluations.count += 1;
      return original;
    }),
    () =>
      Effect.promise(async () => {
        const source = Buffer.from(`${code}\n// ${evaluations.count}`).toString("base64");
        const module: Readonly<Record<string, unknown>> = await import(
          `data:text/javascript;base64,${source}`
        );
        return { module, fetch: globalThis.fetch };
      }),
    (original) =>
      Effect.sync(() => {
        globalThis.fetch = original;
      }),
  );
