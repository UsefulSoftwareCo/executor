import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const badUrl = onBoth({
  prefix: "hosted-mcp-app",
  name: "bad-url",
  feature: "apps.add-from-mcp-server",
  title: (product) =>
    `On ${product}, an MCP server address that is not a usable web address is refused, and no app is created`,
  selfHostBuildsApps: true,
  proves: ["apps.add-from-mcp-server/invalid-url-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "apps.add-from-mcp-server/invalid-url-refused",
      caption: "The form refuses the address",
    },
  ],
});

const cloudWithServer = {
  feature: "apps.add-from-mcp-server",
  surface: "cloud-web",
  instance: "cloud",
  person: "signed-in",
  provider: "mcp",
} as const;

export const fromUrl = {
  ...cloudWithServer,
  id: "hosted-mcp-app.from-url-cloud",
  title:
    "On Cloud, a name and an MCP server's address create an app whose Tools tab lists the server's tools",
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
  ...cloudWithServer,
  id: "hosted-mcp-app.sign-in-cloud",
  title:
    "On Cloud, an MCP server that needs sign-in asks for an account before its tools are listed",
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
