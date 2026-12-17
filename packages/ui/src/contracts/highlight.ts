import { settles } from "../implementation/hooks/settle.ts";
import { Effect } from "effect";
import { HighlightUnavailable } from "./highlight-engine.ts";
import { Atom } from "effect/reactivity";
import type { HighlighterCore } from "shiki/core";
import type { CodeLanguage } from "./code-language.ts";

export { HighlightUnavailable, type HighlightEngine } from "./highlight-engine.ts";

export const highlighterAtom = settles(
  Atom.make(
    Effect.tryPromise({
      try: () => import("../implementation/highlight-engine.ts"),
      catch: () => new HighlightUnavailable({}),
    }).pipe(Effect.flatMap((module) => module.highlighter)),
  ),
).pipe(Atom.keepAlive);

export const highlightedAtom = Atom.family(
  (input: { readonly code: string; readonly language: CodeLanguage }) =>
    settles(
      Atom.make((get) =>
        Effect.gen(function* () {
          const engine = yield* get.result(highlighterAtom);
          yield* Effect.tryPromise({
            try: () => engine.load(input.language),
            catch: () => new HighlightUnavailable({}),
          });
          return highlightTokens(engine.highlighter, input.code, input.language);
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
