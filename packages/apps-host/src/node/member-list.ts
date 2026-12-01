import type { McpTool, UnavailablePart } from "./storage.ts";

export interface ListedTool {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly inputSchema: unknown;
  readonly outputSchema?: unknown;
  readonly annotations?: { readonly readOnlyHint?: boolean | undefined } | undefined;
  readonly _meta?: unknown;
}

const MAX_REVISION_LENGTH = 128;

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export const storedToolOf = (tool: ListedTool): McpTool => {
  const meta = recordOf(tool._meta);
  return {
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    description: tool.description ?? "",
    inputSchema: tool.inputSchema as McpTool["inputSchema"],
    ...(tool.outputSchema === undefined
      ? {}
      : { outputSchema: tool.outputSchema as McpTool["inputSchema"] }),
    readOnly: tool.annotations?.readOnlyHint === true,
    ...(meta?.["io.executor/approval"] === "per-call" ? { approval: "per-call" as const } : {}),
    ...(typeof meta?.["io.executor/revision"] === "string" &&
    meta["io.executor/revision"].length <= MAX_REVISION_LENGTH
      ? { revision: meta["io.executor/revision"] }
      : {}),
    ...(meta?.["io.executor/describe"] === "per-tool" ? { perTool: true as const } : {}),
  };
};

export const memberListText = (list: {
  readonly tools: ReadonlyArray<McpTool>;
  readonly instructions: string | null;
  readonly listedTotal: number | null;
  readonly unavailable: ReadonlyArray<UnavailablePart> | null;
}) =>
  JSON.stringify({
    tools: list.tools,
    instructions: list.instructions,
    ...(list.listedTotal === null ? {} : { listedTotal: list.listedTotal }),
    ...(list.unavailable === null ? {} : { unavailable: list.unavailable }),
  });
