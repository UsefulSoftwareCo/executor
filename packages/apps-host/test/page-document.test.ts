import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { buildNewFormatApp, testAppFiles } from "../testing/new-format-build.ts";
import declarations from "./page-document.verifies.ts";

const app = testAppFiles("preview-notes");
const { "preview.ts": _demo, ...withoutDemo } = app;

const documents = (files: Readonly<Record<string, string>>, document: string) =>
  Effect.gen(function* () {
    const built = yield* Effect.promise(() =>
      buildNewFormatApp(
        { ...files, "ui/index.html": document },
        { registry: "http://127.0.0.1:9", pagePackages: {} },
      ),
    );
    if (!built.ok) return expect.unreachable(built.error.message);
    return [built.value.page, built.value.preview].flatMap((output) =>
      (output?.files ?? [])
        .filter(({ path }) => path === "index.html")
        .map(({ base64 }) => Buffer.from(base64, "base64").toString()),
    );
  });

const root = `<div id="root"></div><script type="module" src="/src/main.tsx"></script>`;
const viewports = (html: string) => html.match(/<meta name="viewport"[^>]*>/gu);

tests(declarations, {
  "a-bare-document-is-completed": property(
    {},
    () =>
      Effect.gen(function* () {
        const bare = yield* documents(app, root);
        expect(bare).toHaveLength(2);
        for (const document of bare) {
          expect(document).toMatch(/^<!DOCTYPE html>/iu);
          expect(viewports(document)).toEqual([
            `<meta name="viewport" content="width=device-width, initial-scale=1">`,
          ]);
        }
        const own = `<meta name="viewport" content="width=600">`;
        const [written = ""] = yield* documents(
          withoutDemo,
          `<!doctype html><html><head>${own}</head><body>${root}</body></html>`,
        );
        expect(written.match(/<!doctype/giu)).toHaveLength(1);
        expect(viewports(written)).toEqual([own]);
      }),
    { runs: 1 },
  ),
});
