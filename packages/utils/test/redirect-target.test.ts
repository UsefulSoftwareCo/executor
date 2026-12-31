import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { redirectTarget, sameOriginTarget } from "../src/redirect-target.ts";
import declarations from "./redirect-target.verifies.ts";

const own = "https://own.example";
const piece = Schema.Literals([
  "/",
  "\\",
  "\t",
  "\n",
  "\r",
  "\u0000",
  "\u007f",
  " ",
  ".",
  "..",
  ":",
  "@",
  "?",
  "#",
  "%2f",
  "https:",
  "http:",
  "mailto:",
  "own.example",
  "other.example",
  "page",
]);
const word = Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,8}$/u));

tests(declarations, {
  "agrees-with-the-browser": property(
    { pieces: Schema.Array(piece).check(Schema.isMaxLength(7)), path: word, query: word },
    ({ pieces, path, query }) =>
      Effect.sync(() => {
        const value = pieces.join("");
        const target = redirectTarget(value, own);
        if (target !== null) {
          expect(value).not.toMatch(/[\\\p{Cc}]/u);
          expect(["https:", "http:"]).toContain(target.protocol);
          expect(new URL(value, own).origin).toBe(target.origin);
          const absolute = URL.parse(value);
          if (absolute !== null) expect(absolute.origin).toBe(target.origin);
          const written = target.pathname + target.search + target.hash;
          expect(new URL(written, own).origin).toBe(own);
        }
        const local = sameOriginTarget(value, own);
        if (local !== null) expect(new URL(value, own).origin).toBe(own);

        const page = `/${path}?q=${query}#${path}`;
        expect(sameOriginTarget(page, own)?.href).toBe(own + page);
        expect(redirectTarget(own + page, own)?.href).toBe(own + page);
        expect(redirectTarget(`https://${path}.other.example${page}`, own)?.origin).toBe(
          `https://${path}.other.example`,
        );
        expect(redirectTarget(`http://127.0.0.1:4411${page}`, own)?.origin).toBe(
          "http://127.0.0.1:4411",
        );
        for (const at of [0, 1, page.length]) {
          for (const unsafe of ["\t", "\n", "\r", "\\"])
            expect(redirectTarget(page.slice(0, at) + unsafe + page.slice(at), own)).toBeNull();
        }
        expect(redirectTarget(`/./${page}`, own)).toBeNull();
        expect(redirectTarget(`https:${path}`, own)).toBeNull();
        expect(redirectTarget("https://", own)).toBeNull();
        expect(redirectTarget(undefined, own)).toBeNull();
        expect(redirectTarget(`//other.example${page}`, own)?.origin).not.toBe(own);
      }),
    { runs: 500 },
  ),
});
