const refunds = [
  "---",
  "name: refunds",
  "description: How refunds are made",
  "---",
  "Refund a charge within 30 days of it.",
].join("\n");

const triage = [
  "---",
  "name: triage",
  "description: How tickets are triaged",
  "---",
  "Triage by severity, then by age. See reference.md.",
].join("\n");

export const packagedRefunds = [
  "---",
  "name: refunds",
  "description: How refunds were made before",
  "---",
  "The packaged refunds skill, which the app's catalog replaces.",
].join("\n");

export const skillsCatalogApp = () => [
  { path: "skills/refunds/SKILL.md", content: packagedRefunds },
  {
    path: "package.json",
    content: JSON.stringify({
      name: "skills-catalog",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { McpServer } from "apps";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const app = Layer.mergeAll(
  McpServer.skill({ uri: "skill://refunds/SKILL.md", files: { "SKILL.md": ${JSON.stringify(refunds)} } }),
  McpServer.skill({
    uri: "skill://triage/SKILL.md",
    files: { "SKILL.md": ${JSON.stringify(triage)}, "reference.md": "Severity one comes first." },
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "skills-catalog",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
];

const houseSkill = [
  "---",
  "name: house",
  "description: How this team works",
  "---",
  "Write the ticket before the code.",
].join("\n");

export const githubSkillsApp = (options: { readonly api: string; readonly perMember: boolean }) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "github-skills",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  { path: "skills/house/SKILL.md", content: houseSkill },
  {
    path: "index.ts",
    content: `import { Accounts, McpServer, Provider } from "apps";
import { Skills } from "apps/skills";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const accounts = Accounts.declare({
  user: {
    github: Provider.apiKey({ name: "GitHub", label: "GitHub token", hosts: [${JSON.stringify(new URL(options.api).host)}] }),
  },
});

export const app = Skills.github({
  repo: "acme/skills",
  path: "skills",
  api: ${JSON.stringify(options.api)},
  ${options.perMember ? "http: Effect.map(accounts.user.github.mine, (account) => account.http)," : ""}
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "github-skills",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
];

export const heldSkillApp = (options: { readonly label: string; readonly gate?: string }) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "held-skill",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import { HttpClient } from "effect/http";

const label = ${JSON.stringify(options.label)};
const gate: string | undefined = ${JSON.stringify(options.gate)};
const skill = {
  uri: "skill://pinned/SKILL.md",
  files: {
    "SKILL.md": \`---\\nname: pinned\\ndescription: Version \${label}\\n---\\nRead 1-gate.md, then 2-later.md.\`,
    "1-gate.md": \`gate \${label}\`,
    "2-later.md": \`later \${label}\`,
  },
};
const held = (uri: string) =>
  gate === undefined || !uri.endsWith("/1-gate.md")
    ? Effect.void
    : Effect.flatMap(HttpClient.HttpClient, (http) => http.get(gate)).pipe(
        Effect.flatMap((response) => response.text),
        Effect.orDie,
        Effect.asVoid,
      );
const Catalog = McpServer.skillCatalog({
  list: Effect.succeed([skill]),
  read: (uri) => Effect.as(held(uri), skill),
});
const Ping = Tool.make("ping", { description: "Answers with the app's version", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Ping);
export const app = Layer.mergeAll(
  Catalog,
  McpServer.toolkit(Tools).pipe(Layer.provide(Tools.toLayer({ ping: () => Effect.succeed(\`pong \${label}\`) }))),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "held-skill",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
];
