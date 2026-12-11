import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-skills";

export const read = onBoth({
  prefix,
  name: "read",
  selfHostBuildsApps: true,
  feature: "skills.read-skills",
  title: (product) => `An app's Skills tab on ${product} lists its skills and opens their files`,
  proves: ["skills.read-skills/list-skills", "skills.read-skills/read-skill"],
  checkpoints: [
    {
      id: "listed",
      behavior: "skills.read-skills/list-skills",
      caption: "The Skills tab lists the app's skill with its instructions",
    },
    {
      id: "file",
      behavior: "skills.read-skills/read-skill",
      caption: "Choosing one of the skill's files shows it",
    },
  ],
});

export const first = onBoth({
  prefix,
  name: "first",
  selfHostBuildsApps: true,
  feature: "skills.edit-skills",
  title: (product) => `Give an app on ${product} its first skill`,
  proves: ["skills.edit-skills/first-skill"],
  checkpoints: [
    {
      id: "offered",
      behavior: "skills.edit-skills/first-skill",
      caption: "An app with no skills offers its first skill",
    },
    {
      id: "naming",
      behavior: "skills.edit-skills/first-skill",
      caption: "Naming the skill shows the identifier it will have",
    },
    {
      id: "created",
      behavior: "skills.edit-skills/first-skill",
      caption: "The new skill is listed, saved and deployed",
    },
  ],
});

export const save = onBoth({
  prefix,
  name: "save",
  selfHostBuildsApps: true,
  feature: "skills.edit-skills",
  title: (product) => `Saving a skill edit on ${product} saves and deploys it`,
  proves: ["skills.edit-skills/save-and-deploy"],
  checkpoints: [
    {
      id: "saved",
      behavior: "skills.edit-skills/save-and-deploy",
      caption: "Saving says Saved and deployed",
    },
  ],
});

export const discard = onBoth({
  prefix,
  name: "discard",
  selfHostBuildsApps: true,
  feature: "skills.edit-skills",
  title: (product) => `Discard drops an unsaved skill edit on ${product}`,
  proves: ["skills.edit-skills/discard"],
  checkpoints: [
    {
      id: "edited",
      behavior: "skills.edit-skills/discard",
      caption: "An unsaved edit offers Discard",
    },
    {
      id: "discarded",
      behavior: "skills.edit-skills/discard",
      caption: "After Discard the skill shows its saved text",
    },
  ],
});

export const deployFails = onBoth({
  prefix,
  name: "not-live",
  selfHostBuildsApps: true,
  feature: "skills.edit-skills",
  title: (product) =>
    `A skill edit on ${product} whose deploy fails is saved, not deployed, and offers Retry deploy`,
  proves: ["skills.edit-skills/deploy-fails-after-save"],
  checkpoints: [
    {
      id: "not-deployed",
      behavior: "skills.edit-skills/deploy-fails-after-save",
      caption: "The editor says the change is saved but not deployed",
    },
  ],
});

export const memberNoVersion = onBoth({
  prefix: "hosted-skills",
  name: "no-version",
  feature: "skills.read-skills",
  title: (product) =>
    `On ${product}, a member opening an app that was never deployed is told its skills come once the owner deploys it`,
  proves: ["skills.read-skills/not-deployed"],
  checkpoints: [
    {
      id: "member",
      behavior: "skills.read-skills/not-deployed",
      caption: "The Skills tab says the owner needs to deploy the app first, and lists no skill",
    },
  ],
});

export const readOnly = onBoth({
  prefix,
  name: "read-only",
  selfHostBuildsApps: true,
  feature: "skills.edit-skills",
  title: (product) =>
    `On ${product}, a skill the app generates opens read-only and says to ask your agent to update it`,
  proves: ["skills.edit-skills/read-only-skill"],
  checkpoints: [
    {
      id: "read-only",
      behavior: "skills.edit-skills/read-only-skill",
      caption: "The Almanac app's generated seasons skill is read-only, with no Save",
    },
  ],
});
