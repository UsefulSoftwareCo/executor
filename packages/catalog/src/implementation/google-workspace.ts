// external: Google's Workspace MCP servers answer `initialize` and `tools/list` without credentials and refuse only tool calls, so an app without sign-in could not run a tool: https://developers.google.com/workspace/guides/configure-mcp-servers
// external: their resource metadata advertises every alternative scope. These let every tool run, by the scopes each names at https://<host>/.well-known/oauth-protected-resource/<tool>.
const auth = (scope: string) => `https://www.googleapis.com/auth/${scope}`;

interface GoogleMcpServer {
  readonly productApi?: string;
  readonly scopes: ReadonlyArray<string>;
}

const servers: Readonly<Record<string, GoogleMcpServer>> = {
  "gmailmcp.googleapis.com": {
    productApi: "gmail.googleapis.com",
    scopes: ["https://mail.google.com/", auth("gmail.settings.basic")],
  },
  "drivemcp.googleapis.com": { productApi: "drive.googleapis.com", scopes: [auth("drive")] },
  "docsmcp.googleapis.com": { productApi: "docs.googleapis.com", scopes: [auth("documents")] },
  "sheetsmcp.googleapis.com": {
    productApi: "sheets.googleapis.com",
    scopes: [auth("spreadsheets")],
  },
  "slidesmcp.googleapis.com": {
    productApi: "slides.googleapis.com",
    scopes: [auth("presentations")],
  },
  "calendarmcp.googleapis.com": {
    productApi: "calendar-json.googleapis.com",
    scopes: [auth("calendar")],
  },
  "chatmcp.googleapis.com": {
    productApi: "chat.googleapis.com",
    scopes: [
      auth("chat.spaces.readonly"),
      auth("chat.spaces.create"),
      auth("chat.memberships"),
      auth("chat.memberships.readonly"),
      auth("chat.messages.readonly"),
      auth("chat.messages.create"),
      auth("chat.messages.reactions.create"),
      auth("chat.users.readstate"),
      auth("chat.users.spacesettings"),
    ],
  },
  "tasksmcp.googleapis.com": { scopes: [auth("tasks")] },
  "people.googleapis.com": {
    scopes: [auth("directory.readonly"), auth("userinfo.profile"), auth("contacts.readonly")],
  },
};

const clientGuide = (host: string, productApi: string | undefined) =>
  [
    "In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of type **Web application** and turn on **Use this client for an AI-powered agent**. Google refuses other clients.",
    `Enable ${[host, productApi]
      .filter((service) => service !== undefined)
      .map((service) => `\`${service}\``)
      .join(" and ")} in the same project.`,
    ...(host === "chatmcp.googleapis.com"
      ? ["To send messages, also configure a Google Chat app in that project."]
      : []),
    "See [Google's setup guide](https://developers.google.com/workspace/guides/configure-mcp-servers).",
  ].join(" ");

export const googleWorkspaceSignIn = (href: string) => {
  const { protocol, host, pathname } = new URL(href);
  if (protocol !== "https:" || !/^\/mcp\/v1(?:self)?\/?$/.test(pathname)) return undefined;
  const server = Object.hasOwn(servers, host) ? servers[host] : undefined;
  return server === undefined
    ? undefined
    : { scopes: server.scopes, clientGuide: clientGuide(host, server.productApi) };
};
