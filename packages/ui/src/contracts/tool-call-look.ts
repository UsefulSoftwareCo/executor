import type { Cursor } from "@executor-js/sdk";
import type { ToolCallPage } from "@executor-js/sdk/tool-call-log";

export const toolCallLook = {
  runMs: 120_000,
  enough: 50,
  reason:
    "How long a list of tool calls keeps looking further back by itself when one answer could not reach the end of the range. It asks for one answer at a time, and rests once it has found a page of matches (enough) or an answer arrives after runMs, until the reader asks it to go on.",
} as const;

type Rest = "stopped" | "enough" | "out-of-time";

export interface Look {
  readonly pages: ReadonlyArray<ToolCallPage>;
  readonly last: ToolCallPage;
  readonly found: number;
  readonly startedAt: number;
  readonly foundBefore: number;
  readonly resting: Rest | undefined;
}

export const startLook = (last: ToolCallPage, found: number, now: number): Look => ({
  pages: [],
  last,
  found,
  startedAt: now,
  foundBefore: found,
  resting: undefined,
});

export const lookedAt = (look: Look, page: ToolCallPage, now: number): Look => {
  const found = look.found + page.items.length;
  return {
    ...look,
    pages: [...look.pages, page],
    last: page,
    found,
    resting:
      found - look.foundBefore >= toolCallLook.enough
        ? "enough"
        : now - look.startedAt >= toolCallLook.runMs
          ? "out-of-time"
          : undefined,
  };
};

export const stopLook = (look: Look): Look => ({ ...look, resting: "stopped" });

export const resumeLook = (look: Look, now: number): Look => ({
  ...look,
  startedAt: now,
  foundBefore: look.found,
  resting: undefined,
});

const unfinished = (page: ToolCallPage) => page.next !== undefined && page.searchedTo !== undefined;

export const nextLook = (look: Look): Cursor | undefined =>
  look.resting === undefined && unfinished(look.last) ? look.last.next : undefined;

export const lookIsOver = (look: Look) => !unfinished(look.last);
