// #region skills-source
import { McpServer } from "apps";
import { Skills } from "apps/skills";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { accounts } from "./accounts.ts";

export const TeamSkills = Skills.github({
  repo: "acme/agent-skills",
  path: "skills",
  ref: "main",
  http: Effect.map(accounts.app.github, (account) => account.http),
});

export const Mcp = Layer.mergeAll(TeamSkills).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "team-skills",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp);
// #endregion skills-source
