// #region skill
import { McpServer } from "apps";

import itemsSkill from "./skills/items/SKILL.md" with { type: "text" };

// Served by the app's own MCP server under MCP's Skills extension.
export const ItemsSkill = McpServer.skill({
  uri: "skill://items/SKILL.md",
  files: { "SKILL.md": itemsSkill },
});
// Merge it with the toolkit, then provide the MCP server layer to both:
// Layer.mergeAll(McpServer.toolkit(Items), Ask.layer, ItemsSkill).pipe(Layer.provide(...))
// #endregion skill
