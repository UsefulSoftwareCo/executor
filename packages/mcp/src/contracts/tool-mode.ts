import { Schema } from "effect";

export const ToolMode = Schema.Literals(["optimized", "per-app", "all-tools", "legacy"]);
export type ToolMode = typeof ToolMode.Type;
export const defaultToolMode: ToolMode = "optimized";

export const toolModeParameter = "tool_mode";

export const ClientFamily = Schema.Literals([
  "executor-cli",
  "claude-code",
  "claude-desktop",
  "claude-ai",
  "codex",
  "chatgpt",
  "antigravity",
  "cursor",
  "vscode",
  "windsurf",
  "other",
]);
export type ClientFamily = typeof ClientFamily.Type;

const clientFamilies: ReadonlyArray<readonly [Exclude<ClientFamily, "other">, RegExp]> = [
  ["executor-cli", /\bexecutor[ -]?cli\b/iu],
  ["claude-code", /\bclaude[ -]?code\b/iu],
  ["claude-desktop", /\bclaude desktop\b/iu],
  ["claude-ai", /\bclaude(?:\.?ai)?\b/iu],
  ["codex", /\bcodex\b/iu],
  ["chatgpt", /\bchatgpt\b/iu],
  ["antigravity", /\b(?:antigravity|agy)\b/iu],
  ["cursor", /\bcursor\b/iu],
  ["vscode", /\b(?:visual studio code|vs ?code)\b/iu],
  ["windsurf", /\b(?:windsurf|codeium)\b/iu],
];

export const clientFamilyOfName = (name: string): ClientFamily =>
  clientFamilies.find(([, pattern]) => pattern.test(name))?.[0] ?? "other";
