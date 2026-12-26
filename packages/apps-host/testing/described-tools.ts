import type { McpBackend } from "@executor-js/mcp";
import type { AppId, ToolName } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { restrictMcpBackend } from "../../mcp-auth/src/implementation/backend.ts";
import { describeCatalog } from "../../mcp/src/implementation/execute.ts";
import type { SkillsHost, ToolsAnswer } from "./deployment-skills.ts";

const tool = (name: string, more: Readonly<Record<string, unknown>> = {}) => ({
  name,
  description: `Does ${name}.\n\nAt length.`,
  inputSchema: {
    type: "object",
    properties: { [`field_of_${name.length}`]: { type: "string", description: name } },
  },
  annotations: { readOnlyHint: name.startsWith("get") },
  ...more,
});

const shopTools = [
  tool("get_invoice"),
  tool("list_invoice", {
    outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
  }),
  tool("billing.refund"),
  tool("twice", { description: "The first of two." }),
  tool("a%b"),
  tool("with space"),
  tool("page_only", {
    _meta: { ui: { resourceUri: "ui://shop/page.html", visibility: ["app"] } },
  }),
  tool("summarised", { _meta: { "io.executor/describe": "per-tool" } }),
  tool("twice", { description: "The second of two." }),
];

export const sharedPaths = [
  "shop.get_invoice",
  "tools.shop.list_invoice",
  "shop.billing.refund",
  "shop.twice",
  "shop.a%25b",
  'tools.shop["with space"]',
  "shop.summarised",
  "till.open",
] as const;

export const otherPaths = [
  "shop.page_only",
  "shop.get_invoic",
  "shop.a%b",
  "shop.get_invoice\0",
  "shop.get\ud83d",
  "shop.billing",
  "shop.",
  "shop",
  "till.get_invoice",
  "mine.only_other",
  "broken.get_invoice",
  "moving.go",
  "waiting.get_invoice",
  "nowhere.get_invoice",
  "",
] as const;

export const askedPaths = [...sharedPaths, "mine.only_member", ...otherPaths] as const;

const refuses = (code: number, message: string, data?: unknown): ToolsAnswer => ({
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

export const installShops = (host: SkillsHost) =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const install = (name: string, listsTools: (caller: string | undefined) => ToolsAnswer) =>
      Effect.gen(function* () {
        const { app, deploy, beginDeploy } = yield* host.install(name);
        yield* deploy({
          id: `dpl_${name}`,
          packaged: [],
          served: [],
          listsTools: (caller) => {
            asked.push(name);
            return listsTools(caller);
          },
        });
        return { app, beginDeploy };
      });
    const { app: shop } = yield* install("Shop", () => ({ tools: shopTools }));
    yield* install("Till", () => ({ tools: [tool("open"), tool("close")] }));
    yield* install("Mine", (caller) =>
      caller === undefined
        ? refuses(-32001, "Ask for someone", { reason: "caller-required", prefix: null })
        : { tools: [tool(`only_${caller}`), tool("shared")] },
    );
    yield* install("Broken", () => refuses(-32603, "The remote server is down"));
    const moving = yield* install("Moving", () => ({ tools: [tool("go")] }));
    yield* moving.beginDeploy("dpl_Moved");
    yield* host.install("Waiting");
    return { shop, asked };
  });

export const allowing =
  (app: AppId, names: ReadonlyArray<string>) =>
  (backend: McpBackend<Error>): McpBackend<Error> =>
    restrictMcpBackend(
      backend,
      Effect.succeed({
        id: "grant",
        target: { kind: "mcp", mode: "model" },
        policy: {
          kind: "tools",
          approval: "client",
          apps: [{ app, tools: { kind: "selected", names: names as ReadonlyArray<ToolName> } }],
        },
      } as never),
    );

export const readingWholeLists = (backend: McpBackend<Error>): McpBackend<Error> => ({
  ...backend,
  listTools: (input, options = {}) => {
    const { names: _names, ...whole } = options;
    return backend.listTools(input, whole);
  },
});

export const describePaths = (backend: McpBackend<Error>, paths: ReadonlyArray<string>) =>
  describeCatalog(backend, { paths });

const listRead = /select (?<columns>.*?) as tools from apps_host_deployments/su;
export const listReads = (statements: ReadonlyArray<string>) =>
  statements.flatMap((statement) => {
    const columns = listRead.exec(statement)?.groups?.["columns"];
    return columns === undefined ? [] : [columns.trim() === "d.tools" ? "whole" : "named"];
  });
