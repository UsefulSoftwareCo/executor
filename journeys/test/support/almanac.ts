import type { HostedPerson } from "../../src/implementation/harness.ts";
import { createSource } from "./hosted-apps.ts";

const almanacIndex = `import { defineApp, dynamicSkills, object, query, router } from "apps";
import { fileSkill } from "apps/skills";

const season = query({ description: "Say which season the almanac is in", input: object({}) }, async () => ({ season: "spring" }));

export default defineApp({}, async () => ({
  tools: router({ season }),
  dynamicSkills: dynamicSkills({
    list: async () => [
      await fileSkill([
        {
          path: "SKILL.md",
          content: "---\\nname: seasons\\ndescription: Tell the seasons apart with the Almanac app.\\n---\\n\\nAsk the almanac which season it is before planting.\\n",
        },
      ]),
    ],
  }),
}));
`;

export const almanacFiles = (version: string) => ({
  "index.ts": almanacIndex,
  "package.json": `${JSON.stringify({ name: "almanac", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const createAlmanac = (person: HostedPerson) =>
  createSource(person, { name: "Almanac", files: almanacFiles, deploy: true });
