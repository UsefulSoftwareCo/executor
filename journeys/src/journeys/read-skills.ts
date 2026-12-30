import type { Journey } from "../contracts/journey.ts";

const behaviors = [
  "skills.read-skills/list-skills",
  "skills.read-skills/read-skill",
  "skills.read-skills/unknown-skill",
] as const;

export const mcp = {
  id: "read-skills.mcp",
  feature: "skills.read-skills",
  surface: "mcp",
  title: "An agent reads Local catalog instructions and lists and reads skills over MCP",
  instance: "local",
  proves: [...behaviors, "skills.read-skills/local-catalog-instructions"],
  checkpoints: [],
} as const satisfies Journey;

export const cli = {
  id: "read-skills.cli",
  feature: "skills.read-skills",
  surface: "cli",
  title: "executor skills lists and reads skills",
  instance: "local",
  proves: behaviors,
  checkpoints: [],
} as const satisfies Journey;

export const web = {
  id: "read-skills.web",
  feature: "skills.read-skills",
  surface: "local-web",
  title: "An app's Skills tab lists its skills and opens their files",
  instance: "local",
  proves: ["skills.read-skills/list-skills", "skills.read-skills/read-skill"],
  checkpoints: [
    {
      id: "listed",
      behavior: "skills.read-skills/list-skills",
      caption: "The Skills tab lists the app's skill and opens its instructions",
    },
    {
      id: "file",
      behavior: "skills.read-skills/read-skill",
      caption: "Choosing the skill's other file shows it",
    },
  ],
} as const satisfies Journey;
