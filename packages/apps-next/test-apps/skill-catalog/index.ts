import { McpServer } from "apps";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

const pixel = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

const skills: ReadonlyArray<McpServer.SkillOptions> = [
  {
    uri: "skill://refunds/SKILL.md",
    files: {
      "SKILL.md":
        "---\nname: refunds\ndescription: Process refunds with the billing tools\n---\n\nRead references/policy.md first.\n",
      "references/policy.md": "Refunds above 500 need a manager.\n",
    },
  },
  {
    uri: "skill://brand/SKILL.md",
    files: {
      "SKILL.md": "---\nname: brand\ndescription: The brand's mark\n---\n\nUse assets/mark.png.\n",
      "assets/mark.png": pixel,
    },
  },
];

const owns = (skill: McpServer.SkillOptions, uri: string) =>
  uri === skill.uri ||
  Object.keys(skill.files).some((path) => uri === skill.uri.replace("SKILL.md", path));

const Catalog = McpServer.skillCatalog({
  list: Effect.succeed(skills),
  read: (uri) => Effect.succeed(skills.find((skill) => owns(skill, uri))),
});

export const app = Layer.mergeAll(Catalog).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "skill-catalog",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
