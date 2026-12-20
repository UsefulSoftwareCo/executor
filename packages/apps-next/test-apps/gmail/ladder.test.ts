import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ladderDocument, renderLadder } from "./ladder.ts";

describe("the Gmail ladder's step-by-step document", () => {
  it("is what the five step directories render to now", () => {
    expect(
      readFileSync(ladderDocument, "utf8"),
      "LADDER.md is out of date: run `bun test-apps/gmail/ladder.ts write` in packages/apps-next",
    ).toBe(renderLadder());
  });
});
