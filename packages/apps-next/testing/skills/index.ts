import { Accounts, McpServer, Provider } from "apps";
import { Skills } from "apps/skills";
import { Config, Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
import type { HttpClient } from "effect/http";
import type { KeyValueStore } from "effect/persistence";

const githubHost = new URL(process.env.SKILLS_GITHUB ?? "http://127.0.0.1").host;

export const accounts = Accounts.declare({
  user: {
    github: Provider.oauth2({
      name: "GitHub",
      authorizationUrl: "https://github.example.test/authorize",
      tokenUrl: "https://github.example.test/token",
      hosts: [githubHost],
    }),
  },
});

const Note = Tool.make("note", {
  description: "Keep a note",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);
const NotesTools = Toolkit.make(Note);
const NotesToolsLive = NotesTools.toLayer({ note: ({ text }) => Effect.succeed(`noted: ${text}`) });

const served = (
  parts: (
    api: string,
  ) => Layer.Layer<
    never,
    never,
    | McpServer.ToolCatalogs
    | McpServer.McpServer
    | HttpClient.HttpClient
    | KeyValueStore.KeyValueStore
  >,
) => {
  const Mcp = Layer.unwrap(Effect.map(Config.String("github_api"), parts)).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "team-skills",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );
  return { Mcp, app: Layer.mergeAll(Mcp) };
};

const publicSkills = (api: string) => Skills.github({ repo: "acme/skills", path: "skills", api });

export const variants = {
  public: served(publicSkills),
  "with-tools": served((api) =>
    Layer.mergeAll(
      McpServer.toolkit(NotesTools).pipe(Layer.provide(NotesToolsLive)),
      publicSkills(api),
    ),
  ),
  "with-recorded": served((api) =>
    Layer.mergeAll(
      McpServer.skill({
        uri: "skill://triage/SKILL.md",
        files: {
          "SKILL.md": "---\nname: triage\ndescription: The app's own triage\n---\n\nAsk first.\n",
        },
      }).pipe(Layer.orDie),
      publicSkills(api),
    ),
  ),
  "well-known": served((api) => Skills.wellKnown({ url: `${api}/` })),
  private: served((api) =>
    Skills.github({
      repo: "acme/skills",
      path: "skills",
      api,
      http: Effect.map(accounts.user.github.mine, (account) => account.http),
    }),
  ),
};
