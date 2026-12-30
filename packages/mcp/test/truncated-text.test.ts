import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import type { AppId, ToolName, VersionId } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { directTool } from "../src/implementation/tool-surface.ts";
import declarations from "./truncated-text.verifies.ts";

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
            slug: "notes",
            name: "Notes",
            router: "notes",
          },
          tool: {
            name: "search" as ToolName,
            description: `${"x".repeat(padding)}${astral.repeat(40)}`,
            inputSchema: { type: "object" },
            readOnly: true,
            app: "app_notes" as AppId,
            version: "v1" as VersionId,
          },
        });
        const description = listed.description ?? "";
        expect(description.length).toBeLessThanOrEqual(2_000);
        expect(description.endsWith("…")).toBe(true);
        expect(() => encodeURIComponent(description)).not.toThrow();
      }),
  ),
});
