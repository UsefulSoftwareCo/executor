export const MCP_APPS_EXTENSION = "io.modelcontextprotocol/ui";

export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const executorClientExtensions: Readonly<Record<string, Readonly<Record<string, unknown>>>> =
  {
    [MCP_APPS_EXTENSION]: { mimeTypes: [MCP_APP_MIME_TYPE] },
  };

export const executorClientCapabilities = { extensions: executorClientExtensions };

export type McpCallAudience = "model" | "app";

export const visibleToModel = (
  ui: { readonly visibility?: ReadonlyArray<"model" | "app"> | undefined } | undefined,
) => ui?.visibility === undefined || ui.visibility.includes("model");
