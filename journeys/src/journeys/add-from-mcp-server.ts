import type { Journey } from "../contracts/journey.ts";

export const invalidUrl = {
  id: "add-from-mcp-server.invalid-url",
  feature: "apps.add-from-mcp-server",
  surface: "local-web",
  title: "A URL that is not a usable web address is refused, and no app is created",
  instance: "local",
  proves: ["apps.add-from-mcp-server/invalid-url-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "apps.add-from-mcp-server/invalid-url-refused",
      caption: "The form refuses the address",
    },
    {
      id: "no-app",
      behavior: "apps.add-from-mcp-server/invalid-url-refused",
      caption: "The Apps page has no new app",
    },
  ],
} as const satisfies Journey;

export const fromUrl = {
  id: "add-from-mcp-server.from-url",
  feature: "apps.add-from-mcp-server",
  surface: "local-web",
  title: "A name and an MCP server's URL create an app whose Tools tab lists the server's tools",
  instance: "local",
  provider: "mcp",
  proves: ["apps.add-from-mcp-server/create-from-url"],
  checkpoints: [
    {
      id: "created",
      behavior: "apps.add-from-mcp-server/create-from-url",
      caption: "The new app opens on its overview",
    },
    {
      id: "tools",
      behavior: "apps.add-from-mcp-server/create-from-url",
      caption: "Its Tools tab lists the server's tools",
    },
  ],
} as const satisfies Journey;

export const serverSignIn = {
  id: "add-from-mcp-server.sign-in",
  feature: "apps.add-from-mcp-server",
  surface: "local-web",
  title: "An MCP server that needs sign-in asks for an account before its tools are listed",
  instance: "local",
  provider: "mcp",
  proves: ["apps.add-from-mcp-server/server-sign-in"],
  checkpoints: [
    {
      id: "needs-account",
      behavior: "apps.add-from-mcp-server/server-sign-in",
      caption: "Before signing in, the app asks for an account instead of listing tools",
    },
    {
      id: "tools",
      behavior: "apps.add-from-mcp-server/server-sign-in",
      caption: "After connecting the account at the server, Tools lists the server's tools",
    },
  ],
} as const satisfies Journey;
