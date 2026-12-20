import type { Journey } from "../contracts/journey.ts";

export const nameCloud = {
  id: "create-organization.name-cloud",
  feature: "organizations.create-organization",
  surface: "cloud-web",
  title: "On Cloud, someone new names their team and its setup opens under the team's handle",
  instance: "cloud",
  person: "none",
  proves: ["organizations.create-organization/create-with-name"],
  checkpoints: [
    {
      id: "form",
      behavior: "organizations.create-organization/create-with-name",
      caption: "Someone new is asked to create their team",
    },
    {
      id: "setup",
      behavior: "organizations.create-organization/create-with-name",
      caption: "Creating the team opens its setup",
    },
  ],
} as const satisfies Journey;

export const blankCloud = {
  id: "create-organization.blank-cloud",
  feature: "organizations.create-organization",
  surface: "cloud-web",
  title: "On Cloud, a blank team name is refused and no team is created",
  instance: "cloud",
  person: "none",
  proves: ["organizations.create-organization/invalid-details-refused"],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.create-organization/invalid-details-refused",
      caption: "A blank team name is refused beside the field",
    },
    {
      id: "still-new",
      behavior: "organizations.create-organization/invalid-details-refused",
      caption: "After a reload the person is still asked to create a team",
    },
  ],
} as const satisfies Journey;
