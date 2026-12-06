import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "connections.legacy-urls",
  title: "Executor v1 MCP URLs",
  summary:
    "MCP clients set up with an Executor v1 URL keep working after signing in again to the organization the URL names.",
  reaches: [
    reach(
      "cloud-web",
      [
        "A client using a v1 MCP URL signs in",
        "Connect to Executor",
        "Organization: the one this Executor v1 URL names",
      ],
      [
        route("/mcp/authorize"),
        http("GET", "/.well-known/oauth-protected-resource/mcp/toolkits/:toolkit"),
        http("GET", "/.well-known/oauth-protected-resource/:selector/mcp"),
      ],
    ),
    reach(
      "cloud-web",
      ["A client using a v1 URL reaches the edge host"],
      [
        http("GET", "/api/v1-handoff"),
        http("*", "/:selector/mcp"),
        http("*", "/mcp/toolkits/:toolkit"),
        http("*", "/:selector/mcp/toolkits/:toolkit"),
        http("GET", "/.well-known/oauth-protected-resource/:selector/mcp/toolkits/:toolkit"),
        http("*", "/api/auth/login"),
        http("*", "/api/auth/callback"),
        http("*", "/api/auth/logout"),
        http("*", "/api/auth/me"),
        http("GET", "/sign-up"),
        http("GET", "/signup"),
        http("GET", "/api/oauth/client-id-metadata.json"),
        http("GET", "/api/oauth/client-id-metadata/*"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "v1-url-connects",
      outcome: "works",
      observed: "Signing in from a v1 URL connects the client to the organization that URL names.",
      proof: "The client lists that organization's tools.",
    },
    {
      id: "toolkit-url",
      outcome: "works",
      observed: "A v1 toolkit URL gives the client your copy of that toolkit.",
      proof: "The consent page names the toolkit under Access.",
    },
  ],
};
