import { onBoth } from "./hosted-pair.ts";

export const manage = onBoth({
  prefix: "groups",
  name: "manage",
  feature: "organizations.groups",
  title: (product) => `Create a group, add a member and delete it on ${product}`,
  proves: [
    "organizations.groups/create-group",
    "organizations.groups/add-members",
    "organizations.groups/delete-group",
  ],
  checkpoints: [
    {
      id: "created",
      behavior: "organizations.groups/create-group",
      caption: "A new group has no members",
    },
    {
      id: "member-added",
      behavior: "organizations.groups/add-members",
      caption: "Adding an organization member lists them in the group",
    },
    {
      id: "deleted",
      behavior: "organizations.groups/delete-group",
      caption: "Deleting the group removes it",
    },
  ],
});

export const memberRefused = onBoth({
  prefix: "groups",
  name: "member",
  feature: "organizations.groups",
  title: (product) => `A member who is not an admin on ${product} cannot create a group`,
  proves: ["organizations.groups/only-admins-create"],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.groups/only-admins-create",
      caption:
        "Groups tells a member that an organization admin can create groups, and Create group is unavailable",
    },
  ],
});
