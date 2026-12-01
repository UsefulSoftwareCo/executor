import { servedSkills } from "../src/node/served-skills.ts";

const skill = (name: string, from: string) => ({
  name,
  description: `${name}, from ${from}`,
  files: { "SKILL.md": `---\nname: ${name}\ndescription: ${name}, from ${from}\n---\n\n${from}\n` },
});

const tools = skill("tools", "the app's instructions");
const served = servedSkills(
  [tools],
  [
    skill("refunds", "the packaged skills/ folder"),
    skill("billing", "the packaged skills/ folder"),
  ],
  [
    skill("refunds", "the app's skill catalog"),
    skill("refunds", "the app's skill catalog, listed twice"),
    skill("guides", "the app's skill catalog"),
    skill("tools", "the app's skill catalog"),
  ],
);
const none = servedSkills([], [skill("refunds", "the packaged skills/ folder")], []);

console.log(
  JSON.stringify({
    served: served.skills.map((entry) => ({ name: entry.name, description: entry.description })),
    replaced: served.replaced,
    shadowed: served.shadowed,
    withoutCatalog: {
      served: none.skills.map((entry) => entry.description),
      replaced: none.replaced,
    },
  }),
);
