import { HighlightUnavailable, type HighlightEngine } from "../contracts/highlight.ts";
import type { CodeLanguage } from "../contracts/code-language.ts";
import { Effect } from "effect";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import light from "shiki/themes/github-light.mjs";
import dark from "shiki/themes/github-dark.mjs";

const grammars = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
} as const;

type GrammarLanguage = keyof typeof grammars;

const hasGrammar = (language: CodeLanguage): language is GrammarLanguage => language !== "text";

const languageLoads = new WeakMap<HighlighterCore, Map<string, Promise<void>>>();

const loadLanguage = (highlighter: HighlighterCore, language: CodeLanguage): Promise<void> => {
  if (!hasGrammar(language) || highlighter.getLoadedLanguages().includes(language))
    return Promise.resolve();
  let loads = languageLoads.get(highlighter);
  if (loads === undefined) {
    loads = new Map();
    languageLoads.set(highlighter, loads);
  }
  const existing = loads.get(language);
  if (existing !== undefined) return existing;
  const pending = highlighter.loadLanguage(grammars[language]).catch((error: unknown) => {
    loads.delete(language);
    throw error;
  });
  loads.set(language, pending);
  return pending;
};

export const highlighter = Effect.acquireRelease(
  Effect.tryPromise({
    try: async (): Promise<HighlightEngine> => {
      const core = await createHighlighterCore({
        themes: [light, dark],
        engine: createJavaScriptRegexEngine(),
      });
      return { highlighter: core, load: (language) => loadLanguage(core, language) };
    },
    catch: () => new HighlightUnavailable({}),
  }),
  (value) => Effect.sync(() => value.highlighter.dispose()),
);
