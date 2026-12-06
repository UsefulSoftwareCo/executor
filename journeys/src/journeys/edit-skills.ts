import type { Journey } from "../contracts/journey.ts";

export const firstSkill = {
  id: "edit-skills.first-skill",
  feature: "skills.edit-skills",
  surface: "local-web",
  title: "An app with no skills offers its first skill, and the new skill is listed",
  instance: "local",
  proves: ["skills.edit-skills/first-skill"],
  checkpoints: [
    {
      id: "offered",
      behavior: "skills.edit-skills/first-skill",
      caption: "Give your app its first skill",
    },
    {
      id: "naming",
      behavior: "skills.edit-skills/first-skill",
      caption: "New skill asks for a name, identifier and description",
    },
    {
      id: "created",
      behavior: "skills.edit-skills/first-skill",
      caption: "The new skill is listed",
    },
  ],
} as const satisfies Journey;

export const saveAndDeploy = {
  id: "edit-skills.save-and-deploy",
  feature: "skills.edit-skills",
  surface: "local-web",
  title: "Saving an edited skill deploys it, and the skills tool returns the new text",
  instance: "local",
  proves: ["skills.edit-skills/save-and-deploy"],
  checkpoints: [
    {
      id: "saved",
      behavior: "skills.edit-skills/save-and-deploy",
      caption: "The edit is saved and deployed",
    },
  ],
} as const satisfies Journey;

export const discard = {
  id: "edit-skills.discard",
  feature: "skills.edit-skills",
  surface: "local-web",
  title: "Discard drops unsaved edits",
  instance: "local",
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
      caption: "After Discard the saved text is back",
    },
  ],
} as const satisfies Journey;

export const deployFails = {
  id: "edit-skills.deploy-fails",
  feature: "skills.edit-skills",
  surface: "local-web",
  title: "When the deploy after a save fails, the editor says so and offers Retry deploy",
  instance: "local",
  proves: ["skills.edit-skills/deploy-fails-after-save"],
  checkpoints: [
    {
      id: "not-deployed",
      behavior: "skills.edit-skills/deploy-fails-after-save",
      caption: "Saved, but not deployed, with Retry deploy",
    },
  ],
} as const satisfies Journey;

export const readOnly = {
  id: "edit-skills.read-only",
  feature: "skills.edit-skills",
  surface: "local-web",
  title: "A skill the app generates opens read-only and says to ask your agent to update it",
  instance: "local",
  proves: ["skills.edit-skills/read-only-skill"],
  checkpoints: [
    {
      id: "read-only",
      behavior: "skills.edit-skills/read-only-skill",
      caption: "The built-in app's executor skill is read-only, with no Save",
    },
  ],
} as const satisfies Journey;
