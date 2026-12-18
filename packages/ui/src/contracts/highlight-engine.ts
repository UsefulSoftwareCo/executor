import { Schema } from "effect";
import type { HighlighterCore } from "shiki/core";
import type { CodeLanguage } from "./code-language.ts";

export class HighlightUnavailable extends Schema.TaggedError<HighlightUnavailable>()(
  "HighlightUnavailable",
  {},
) {}

export interface HighlightEngine {
  readonly highlighter: HighlighterCore;
  readonly load: (language: CodeLanguage) => Promise<void>;
}
