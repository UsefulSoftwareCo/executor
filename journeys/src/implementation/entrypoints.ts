import {
  areas,
  servers,
  serverBySurface,
  webAppBySurface,
  webApps,
  type ClaimedEntrypoint,
  type ClaimedEntrypoints,
  type Entrypoint,
  type Feature,
  type FeatureId,
  type FeatureMap,
  type Server,
  type WebApp,
} from "../contracts/feature.ts";

export const entrypointKey = (entrypoint: Entrypoint): string => {
  switch (entrypoint.kind) {
    case "web-route":
      return entrypoint.path;
    case "http":
      return `${entrypoint.method} ${entrypoint.path}`;
    case "cli":
      return entrypoint.command;
    case "mcp-tool":
      return entrypoint.tool;
    case "ipc":
      return entrypoint.channel;
  }
};

export const byCodePoint = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export const allFeatures = (map: FeatureMap): ReadonlyArray<Feature> =>
  areas.flatMap((area) => map[area]).toSorted((left, right) => byCodePoint(left.id, right.id));

type Collected = Map<string, Set<FeatureId>>;

const add = (collected: Collected, key: string, feature: FeatureId) => {
  const features = collected.get(key) ?? new Set<FeatureId>();
  features.add(feature);
  collected.set(key, features);
};

const listed = (collected: Collected): ReadonlyArray<ClaimedEntrypoint> =>
  [...collected.entries()]
    .map(([key, features]) => ({ key, features: [...features].toSorted(byCodePoint) }))
    .toSorted((left, right) => byCodePoint(left.key, right.key));

export const claimedEntrypoints = (map: FeatureMap): ClaimedEntrypoints => {
  const webRoutes = new Map<WebApp, Collected>(webApps.map((app) => [app, new Map()]));
  const http = new Map<Server, Collected>(servers.map((server) => [server, new Map()]));
  const cli: Collected = new Map();
  const mcpTools: Collected = new Map();
  const ipc: Collected = new Map();
  for (const feature of allFeatures(map)) {
    for (const reach of feature.reaches) {
      for (const entrypoint of reach.entrypoints) {
        const key = entrypointKey(entrypoint);
        if (entrypoint.kind === "web-route") {
          const app = webAppBySurface[reach.surface];
          const collected = app === undefined ? undefined : webRoutes.get(app);
          if (collected !== undefined) add(collected, key, feature.id);
        } else if (entrypoint.kind === "http") {
          const server = serverBySurface[reach.surface];
          const collected = server === undefined ? undefined : http.get(server);
          if (collected !== undefined) add(collected, key, feature.id);
        } else if (entrypoint.kind === "cli") add(cli, key, feature.id);
        else if (entrypoint.kind === "mcp-tool") add(mcpTools, key, feature.id);
        else add(ipc, key, feature.id);
      }
    }
  }
  const forApp = (app: WebApp) => listed(webRoutes.get(app) ?? new Map());
  const forServer = (server: Server) => listed(http.get(server) ?? new Map());
  return {
    webRoutes: {
      local: forApp("local"),
      cloud: forApp("cloud"),
      "self-host": forApp("self-host"),
      docs: forApp("docs"),
      marketing: forApp("marketing"),
    },
    http: {
      local: forServer("local"),
      cloud: forServer("cloud"),
      "self-host": forServer("self-host"),
    },
    cli: listed(cli),
    mcpTools: listed(mcpTools),
    ipc: listed(ipc),
  };
};
