import { cacheKey } from "../../../packages/app-cache/src/index.ts";
import { Effect } from "effect";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import framework from "../../../packages/apps/package.json" with { type: "json" };

const saveList = (id: string) => {
  const tool = {
    name: "browser_click",
    description: "Click on a page",
    annotations: { readOnlyHint: false, destructiveHint: true },
  };
  const full = { ...tool, inputSchema: { type: "object", properties: {} } };
  const saved = [
    [["tool", tool.name], full],
    [["page", 0], [full]],
    [["summary", 0], [tool]],
  ].map(([part, value]) => ({
    key: ["mcp-catalog-v3", id, "saved", ...(part as ReadonlyArray<unknown>)],
    value,
  }));
  return `await cache.get({
    key: ${JSON.stringify(["mcp-catalog-v3", id, "current"])},
    schema: object({ revision: string(), pages: number(), summaries: number() }),
    freshFor: "5 minutes",
    load: async ({ cache }) => {
      await cache.write(${JSON.stringify(saved)}, "1 day")
      return { revision: "saved", pages: 1, summaries: 1 }
    },
  })
  `;
};

export const appOfBeta123 = (options: { readonly savedList: boolean }) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "retired-command-"))),
      (created) => Effect.sync(() => rmSync(created, { recursive: true, force: true })),
    );
    const marker = join(directory, "started");
    const command = {
      command: process.execPath,
      args: ["-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`],
      env: {},
    };
    const url = `https://local-commands.executor.internal/mcp?command=${encodeURIComponent(JSON.stringify(command))}`;
    const list = options.savedList ? saveList(yield* cacheKey({ url })) : "";
    const files = [
      {
        path: "package.json",
        content: JSON.stringify({
          type: "module",
          dependencies: { apps: framework.version, "@modelcontextprotocol/sdk": "1.32.1" },
        }),
      },
      {
        path: "index.ts",
        content: `import { defineApp, number, object, string, toolAnnotations, withApprovals } from "apps"
import { mcpRouter } from "apps/mcp"
import { always } from "apps/operations/approval"
import { url } from "./command.ts"

export default defineApp({}, async ({ signal, cache }) => {
  ${list}return {
  // Ask before running tools the server marks destructive. Edit this rule to change which tools need approval.
  tools: withApprovals(
    await mcpRouter({ url, cache, signal, timeoutMs: 300000 }),
    (tool) => (toolAnnotations(tool)?.destructiveHint === true ? always() : undefined),
  ),
}})
`,
      },
      {
        path: "command.ts",
        content: `/**
 * The command Executor runs on this computer to start the MCP server. Never write a secret here:
 * name it as { "secret": "NAME" }, and its value comes from the account linked to this app.
 */
export const command = ${JSON.stringify(command, null, 2)}

export const url = "https://local-commands.executor.internal/mcp?command=" + encodeURIComponent(JSON.stringify(command))
`,
      },
    ];
    return { files, commandRan: Effect.sync(() => existsSync(marker)) };
  });
