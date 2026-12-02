import { Schema } from "effect";
import { settles } from "../implementation/hooks/settle.ts";
export class HighlightUnavailable extends Schema.TaggedError<HighlightUnavailable>()(
  "HighlightUnavailable",
  {},
) {}
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import type { HighlighterCore } from "shiki/core";

export const highlighterAtom = settles(
  Atom.make(
    Effect.tryPromise({
      try: () => import("../implementation/highlight-engine.ts"),
      catch: () => new HighlightUnavailable({}),
    }).pipe(Effect.flatMap((module) => module.highlighter)),
  ),
).pipe(Atom.keepAlive);

export const highlightedAtom = Atom.family(
  (input: { readonly code: string; readonly language: string }) =>
    settles(
      Atom.make((get) =>
        Effect.gen(function* () {
          const highlighter = yield* get.result(highlighterAtom);
          return highlightTokens(highlighter, input.code, input.language);
        }),
      ),
    ),
);

export function highlightTokens(
  highlighter: Pick<HighlighterCore, "codeToTokens">,
  code: string,
  language: string,
) {
  return highlighter.codeToTokens(code, {
    lang: language,
    themes: { light: "github-light", dark: "github-dark" },
  }).tokens;
}
