export const surfaces = [
  "local-web",
  "cloud-web",
  "self-host-web",
  "local-api",
  "cloud-api",
  "self-host-api",
  "desktop",
  "cli",
  "mcp",
  "docs",
  "marketing",
] as const;
export type Surface = (typeof surfaces)[number];

export const surfaceNames: Readonly<Record<Surface, string>> = {
  "local-web": "Local web dashboard",
  "cloud-web": "Executor Cloud web",
  "self-host-web": "Self-hosted web",
  "local-api": "Local HTTP API, called with the server's API key",
  "cloud-api": "Executor Cloud HTTP API, called with a token",
  "self-host-api": "Self-hosted HTTP API, called with a token",
  desktop: "Desktop app",
  cli: "CLI",
  mcp: "MCP, as an agent uses it",
  docs: "Docs site",
  marketing: "Marketing site",
};

export const areas = [
  "local",
  "install",
  "sign-in",
  "organizations",
  "profile",
  "billing",
  "apps",
  "publishing",
  "accounts",
  "tools",
  "skills",
  "automation",
  "approvals",
  "connections",
  "activity",
  "desktop",
] as const;
export type Area = (typeof areas)[number];

export type FeatureId = `${Area}.${string}`;

export const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "*"] as const;
export type HttpMethod = (typeof httpMethods)[number];

export type WebRoute = {
  readonly kind: "web-route";
  readonly path: `/${string}`;
};

export type HttpEndpoint = {
  readonly kind: "http";
  readonly method: HttpMethod;
  readonly path: `/${string}`;
};

export type CliCommand = {
  readonly kind: "cli";
  readonly command: `executor${string}`;
};

export type McpTool = {
  readonly kind: "mcp-tool";
  readonly tool: string;
};

export type IpcChannel = {
  readonly kind: "ipc";
  readonly channel: string;
};

export type Entrypoint = WebRoute | HttpEndpoint | CliCommand | McpTool | IpcChannel;
export type EntrypointKind = Entrypoint["kind"];

export const entrypointKinds: ReadonlyArray<EntrypointKind> = [
  "web-route",
  "http",
  "cli",
  "mcp-tool",
  "ipc",
];

export const entrypointKindsBySurface: Readonly<Record<Surface, ReadonlyArray<EntrypointKind>>> = {
  "local-web": ["web-route", "http"],
  "cloud-web": ["web-route", "http"],
  "self-host-web": ["web-route", "http"],
  "local-api": ["http"],
  "cloud-api": ["http"],
  "self-host-api": ["http"],
  desktop: ["ipc"],
  cli: ["cli"],
  mcp: ["mcp-tool"],
  docs: ["web-route"],
  marketing: ["web-route", "http"],
};

export const webApps = ["local", "cloud", "self-host", "docs", "marketing"] as const;
export type WebApp = (typeof webApps)[number];

export const servers = ["local", "cloud", "self-host"] as const;
export type Server = (typeof servers)[number];

export const webAppBySurface: Readonly<Partial<Record<Surface, WebApp>>> = {
  "local-web": "local",
  "cloud-web": "cloud",
  "self-host-web": "self-host",
  docs: "docs",
  marketing: "marketing",
};

export const serverBySurface: Readonly<Partial<Record<Surface, Server>>> = {
  "local-web": "local",
  "cloud-web": "cloud",
  "self-host-web": "self-host",
  "local-api": "local",
  "cloud-api": "cloud",
  "self-host-api": "self-host",
  marketing: "cloud",
};

export type Reach = {
  readonly surface: Surface;
  readonly steps: readonly [string, ...Array<string>];
  readonly entrypoints: ReadonlyArray<Entrypoint>;
};

export const outcomes = ["works", "refuses", "fails"] as const;
export type Outcome = (typeof outcomes)[number];

export type Behavior = {
  readonly id: string;
  readonly outcome: Outcome;
  readonly observed: string;
  readonly proof: string;
  readonly surfaces?: readonly [Surface, ...Array<Surface>];
};

export type Feature = {
  readonly id: FeatureId;
  readonly title: string;
  readonly summary: string;
  readonly reaches: readonly [Reach, ...Array<Reach>];
  readonly behaviors: readonly [Behavior, ...Array<Behavior>];
  readonly unsure?: string;
};

export type FeatureMap = Readonly<Record<Area, ReadonlyArray<Feature>>>;

export type ClaimedEntrypoint = {
  readonly key: string;
  readonly features: ReadonlyArray<FeatureId>;
};

export type ClaimedEntrypoints = {
  readonly webRoutes: Readonly<Record<WebApp, ReadonlyArray<ClaimedEntrypoint>>>;
  readonly http: Readonly<Record<Server, ReadonlyArray<ClaimedEntrypoint>>>;
  readonly cli: ReadonlyArray<ClaimedEntrypoint>;
  readonly mcpTools: ReadonlyArray<ClaimedEntrypoint>;
  readonly ipc: ReadonlyArray<ClaimedEntrypoint>;
};

export type MapProblem = {
  readonly feature: FeatureId | undefined;
  readonly message: string;
};

export const entrypointScopes = [
  "web local",
  "web cloud",
  "web self-host",
  "web docs",
  "web marketing",
  "http local",
  "http cloud",
  "http self-host",
  "cli",
  "mcp",
  "ipc",
] as const;
export type EntrypointScope = (typeof entrypointScopes)[number];

export const unclaimedKinds = {
  telemetry: "telemetry the product sends about itself",
  health: "health, version and server identity checks",
  internal: "internal controls other parts of the product call",
  discovery: "machine-readable discovery documents a client reads before a feature starts",
  document: "documents the server renders for a page the feature map names by its web route",
  asset: "static files and assets",
  content: "pages that only present content, with no product behavior",
  protocol: "steps of a protocol whose user-facing feature is claimed elsewhere",
} as const;
export type UnclaimedKind = keyof typeof unclaimedKinds;

export type Unclaimed = {
  readonly scope: EntrypointScope;
  readonly key: string;
  readonly kind: UnclaimedKind;
  readonly reason: string;
};
