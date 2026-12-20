import { onBoth } from "./hosted-pair.ts";

export const noGroups = onBoth({
  prefix: "hosted-app-access",
  name: "no-groups",
  feature: "apps.app-access",
  title: (product) =>
    `Sharing an app with groups on ${product} before any group exists says how to make one, and saving none is refused`,
  proves: ["apps.app-access/no-groups-yet", "apps.app-access/groups-required"],
  checkpoints: [
    {
      id: "no-groups",
      behavior: "apps.app-access/no-groups-yet",
      caption: "Selected groups says No groups available and links to Groups",
    },
    {
      id: "refused",
      behavior: "apps.app-access/groups-required",
      caption: "Saving with no group chosen asks for at least one group",
    },
    {
      id: "kept",
      behavior: "apps.app-access/groups-required",
      caption: "After a reload the app keeps its previous access",
    },
  ],
});

export const everyone = onBoth({
  prefix: "hosted-app-access",
  name: "everyone",
  feature: "apps.app-access",
  title: (product) =>
    `On ${product}, sharing an app with everyone lets a member open it, and making it private again takes it away`,
  proves: ["apps.app-access/share-with-everyone", "apps.app-access/private"],
  checkpoints: [
    {
      id: "shared",
      behavior: "apps.app-access/share-with-everyone",
      caption: "Everyone in the organization is saved as the app's access",
    },
    {
      id: "member-sees",
      behavior: "apps.app-access/share-with-everyone",
      caption: "A member opens the app",
    },
    {
      id: "member-refused",
      behavior: "apps.app-access/private",
      caption: "Once the app is private to its creator again, the member cannot open it",
    },
  ],
});

export const groups = onBoth({
  prefix: "hosted-app-access",
  name: "groups",
  feature: "apps.app-access",
  title: (product) => `On ${product}, sharing an app with a group lets that group's member open it`,
  proves: ["apps.app-access/share-with-groups"],
  checkpoints: [
    {
      id: "shared",
      behavior: "apps.app-access/share-with-groups",
      caption: "The chosen group is saved as the app's access",
    },
    {
      id: "member-sees",
      behavior: "apps.app-access/share-with-groups",
      caption: "A member of that group opens the app",
    },
  ],
});
