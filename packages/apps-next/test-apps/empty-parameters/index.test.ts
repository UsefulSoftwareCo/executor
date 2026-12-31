import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { app } from "./index.ts";

it.effect("a tool with an empty struct for its parameters takes no input", () =>
  Effect.gen(function* () {
    const tested = yield* Testing.make(app);
    const tools = yield* tested.listTools({ as: "u1" });
    const named = (name: string) => tools.find((tool) => tool.name === name);

    expect(tools.map(({ name }) => name).toSorted()).toEqual([
      "clear_items",
      "count_items",
      "newest_item",
      "rename_item",
    ]);
    expect(named("count_items")?.inputSchema).toMatchObject({ type: "object" });
    expect(named("count_items")?.inputSchema).toEqual(named("newest_item")?.inputSchema);
    expect(named("clear_items")?.inputSchema).toEqual(named("newest_item")?.inputSchema);
    expect(named("rename_item")?.inputSchema).toMatchObject({
      properties: { name: { type: "string" } },
      required: ["name"],
    });

    expect(named("count_items")?.description).toBe("Counts the saved items");
    expect(named("count_items")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(named("clear_items")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });

    const counted = yield* tested.callTool("count_items", {}, { as: "u1" });
    expect(counted.structured ?? counted.text).toBe(2);
    const cleared = yield* tested.callTool("clear_items", {}, { as: "u1" });
    expect(cleared.structured ?? cleared.text).toBe(0);
    const renamed = yield* tested.callTool("rename_item", { name: "bread" }, { as: "u1" });
    expect(renamed.structured ?? renamed.text).toBe("bread");
  }).pipe(Effect.scoped),
);
