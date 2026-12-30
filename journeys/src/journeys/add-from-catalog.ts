import type { Journey } from "../contracts/journey.ts";

export const search = {
  id: "add-from-catalog.search",
  feature: "apps.add-from-catalog",
  surface: "local-web",
  title: "The catalog lists its apps, Search apps narrows them, and clearing restores them",
  instance: "local",
  catalog: "stand-in",
  proves: ["apps.add-from-catalog/search-catalog"],
  checkpoints: [
    {
      id: "listed",
      behavior: "apps.add-from-catalog/search-catalog",
      caption: "The catalog lists every app its feed offers",
    },
    {
      id: "narrowed",
      behavior: "apps.add-from-catalog/search-catalog",
      caption: "Searching narrows the list to the matching app",
    },
    {
      id: "cleared",
      behavior: "apps.add-from-catalog/search-catalog",
      caption: "Clearing the search restores the full catalog",
    },
  ],
} as const satisfies Journey;

export const add = {
  id: "add-from-catalog.add",
  feature: "apps.add-from-catalog",
  surface: "local-web",
  title:
    "Adding a catalog app creates it, Open takes it to connect its account, then its tools list",
  instance: "local",
  catalog: "stand-in",
  proves: ["apps.add-from-catalog/add-catalog-app"],
  checkpoints: [
    {
      id: "setup",
      behavior: "apps.add-from-catalog/add-catalog-app",
      caption: "Opening the added app asks to connect the account it needs",
    },
    {
      id: "tools",
      behavior: "apps.add-from-catalog/add-catalog-app",
      caption: "Once its account is linked, its Tools tab lists its tools",
    },
  ],
} as const satisfies Journey;

export const nameTaken = {
  id: "add-from-catalog.name-taken",
  feature: "apps.add-from-catalog",
  surface: "local-web",
  title: "Adding a catalog app whose name is taken asks for another name and adds nothing",
  instance: "local",
  catalog: "stand-in",
  proves: ["apps.add-from-catalog/name-taken"],
  checkpoints: [
    {
      id: "choose-name",
      behavior: "apps.add-from-catalog/name-taken",
      caption: "Adding asks you to choose another name",
    },
    {
      id: "one-app",
      behavior: "apps.add-from-catalog/name-taken",
      caption: "After cancelling, the Apps page still has one app with that name",
      unordered: {
        items: 'link "Open ',
        because: "the Apps page lists apps in id order, and Local mints app ids at random",
      },
    },
  ],
} as const satisfies Journey;
