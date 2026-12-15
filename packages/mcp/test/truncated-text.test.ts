import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import type { AppId, AppSlug, Tool as AppTool, ToolName, VersionId } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { directTool } from "../src/implementation/tool-surface.ts";
import declarations from "./truncated-text.verifies.ts";

const isValidUnicode = (text: string) => {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
};

tests(declarations, {
  "long-description-stays-valid-unicode": property(
    {
      padding: Schema.Int.check(Schema.isBetween({ minimum: 1_970, maximum: 2_000 })),
      astral: Schema.Literals(["😀", "𝔸", "🇺🇳"]),
    },
    ({ padding, astral }) =>
      Effect.sync(() => {
        const listed = directTool({
          name: "notes_search",
          app: {
            id: "app_notes" as AppId,
            slug: "notes" as AppSlug,
            name: "Notes",
            router: "notes",
          } as never,
          tool: {
            name: "search" as ToolName,
            description: `${"x".repeat(padding)}${astral.repeat(40)}`,
            inputSchema: { type: "object" },
            readOnly: true,
            app: "app_notes" as AppId,
            version: "v1" as VersionId,
          } as AppTool,
        });
        const description = listed.description ?? "";
        expect(description.length).toBeLessThanOrEqual(2_000);
        expect(description.endsWith("…")).toBe(true);
        expect(isValidUnicode(description)).toBe(true);
      }),
  ),
});
