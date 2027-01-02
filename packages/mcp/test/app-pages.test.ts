import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { page, readsOfPage } from "../testing/app-pages.ts";
import declarations from "./app-pages.verifies.ts";

const answerIn = (text: string) =>
  JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
    readonly result?: { readonly contents: ReadonlyArray<unknown> };
    readonly error?: { readonly code: number; readonly message: string; readonly data?: unknown };
  };

const codes = { "2025-06-18": -32002, "2026-07-28": -32602 };

tests(declarations, {
  "a-missing-page-says-why": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [protocol, notFound] of Object.entries(codes)) {
          const read = yield* readsOfPage(protocol);
          const shown = yield* read({ contents: [{ uri: "ui://open", text: "<p>Hello</p>" }] });
          expect(answerIn(shown.text).result?.contents).toEqual([
            { uri: page, text: "<p>Hello</p>" },
          ]);
          expect(shown.missing).toEqual([]);

          const absent = yield* read({ missing: "not-found" });
          expect(answerIn(absent.text).error).toMatchObject({
            message: `Resource '${page}' not found`,
            data: { page: "not-found" },
          });
          const unknown = yield* read("storage fails", `${page}-unknown`);
          expect(answerIn(unknown.text).error?.code).toBe(notFound);
          expect(answerIn(absent.text).error?.code).toBe(notFound);
          expect(absent.missing).toEqual(["not-found"]);

          for (const missing of ["app-error", "unreadable", "timed-out", "unreachable"] as const) {
            const failed = yield* read({ missing });
            expect(answerIn(failed.text).error).toEqual({
              code: -32603,
              message: "The app could not provide its page",
              data: { page: missing },
            });
            expect(failed.missing).toEqual([missing]);
          }

          const ours = yield* read("storage fails");
          expect(answerIn(ours.text).error?.code).toBe(-32603);
          expect(answerIn(ours.text).error?.data).toBeUndefined();
          expect(ours.text).not.toMatch(/not found|could not provide/);
          expect(ours.reportedStorage).toBe(true);
          expect(ours.missing).toEqual([]);
        }
      }),
    { runs: 1 },
  ),
});
