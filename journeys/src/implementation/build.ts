import type {
  EntrypointScope,
  Unclaimed,
  UnclaimedKind,
  CliCommand,
  Entrypoint,
  HttpEndpoint,
  HttpMethod,
  IpcChannel,
  McpTool,
  Reach,
  Surface,
  WebRoute,
} from "../contracts/feature.ts";

export const route = (path: `/${string}`): WebRoute => ({ kind: "web-route", path });

export const http = (method: HttpMethod, path: `/${string}`): HttpEndpoint => ({
  kind: "http",
  method,
  path,
});

export const cli = (command: `executor${string}`): CliCommand => ({ kind: "cli", command });

export const tool = (name: string): McpTool => ({ kind: "mcp-tool", tool: name });

export const ipc = (channel: string): IpcChannel => ({ kind: "ipc", channel });

export const orgRoute = (path: "" | `/${string}`): WebRoute =>
  route(`/org/$organizationSlug${path}`);

export const orgApi = (method: HttpMethod, path: "" | `/${string}`): HttpEndpoint =>
  http(method, `/api/organizations/:organization${path}`);

export const reach = (
  surface: Surface,
  steps: readonly [string, ...Array<string>],
  entrypoints: ReadonlyArray<Entrypoint> = [],
): Reach => ({ surface, steps, entrypoints });

export const hosted = (
  steps: readonly [string, ...Array<string>],
  entrypoints: ReadonlyArray<Entrypoint> = [],
): readonly [Reach, Reach] => [
  reach("cloud-web", steps, entrypoints),
  reach("self-host-web", steps, entrypoints),
];

export const hostedApi = (
  steps: readonly [string, ...Array<string>],
  entrypoints: ReadonlyArray<Entrypoint> = [],
): readonly [Reach, Reach] => [
  reach("cloud-api", steps, entrypoints),
  reach("self-host-api", steps, entrypoints),
];

export const unclaimed = (
  scope: EntrypointScope,
  kind: UnclaimedKind,
  reason: string,
  keys: ReadonlyArray<string>,
): ReadonlyArray<Unclaimed> => keys.map((key) => ({ scope, key, kind, reason }));
