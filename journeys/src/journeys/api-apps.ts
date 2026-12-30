import { randomlyOrdered } from "../contracts/listings.ts";
import { onHosts, onHostsWithPage } from "./api-hosts.ts";

const [appCards] = randomlyOrdered;

export const create = onHostsWithPage({
  prefix: "api-apps",
  name: "create",
  feature: "apps.create-app",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API reads the framework reference and creates an app from source files, which the API lists and the dashboard shows`,
  proves: ["apps.create-app/api-create"],
  leavesOut: ["managed-app"],
  checkpoints: [
    {
      id: "shown",
      behavior: "apps.create-app/api-create",
      caption:
        "The dashboard shows the app created through the API: Local's Apps page, and on Cloud and self-host the app's own page, since their Apps page also lists the managed app that arrives in the background",
      unordered: appCards,
    },
  ],
});

export const list = onHosts({
  prefix: "api-apps",
  name: "list",
  feature: "apps.browse-apps",
  hosts: ["local", "cloud", "self-host"],
  leavesOut: ["managed-app"],
  title: (host) =>
    `${host}'s API lists apps added elsewhere as JSON, and refuses a missing or wrong credential`,
  proves: ["apps.browse-apps/api-list"],
});

export const get = onHosts({
  prefix: "api-apps",
  name: "get",
  feature: "apps.app-page",
  hosts: ["local"],
  title: (host) =>
    `${host}'s API reads one app with its requirements and active version, and answers AppNotFound for an unknown id`,
  proves: ["apps.app-page/api-get"],
});

export const rename = onHosts({
  prefix: "api-apps",
  name: "rename",
  feature: "apps.rename-app",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API renames an app, reading it back returns the new name, and a name another app has is refused`,
  proves: ["apps.rename-app/api-rename"],
});

export const remove = onHosts({
  prefix: "api-apps",
  name: "delete",
  feature: "apps.delete-app",
  hosts: ["local", "cloud", "self-host"],
  leavesOut: ["managed-app"],
  title: (host) => `${host}'s API deletes an app, which is then no longer listed`,
  proves: ["apps.delete-app/api-delete"],
});

export const copy = onHostsWithPage({
  prefix: "api-apps",
  name: "copy",
  feature: "apps.copy-app",
  hosts: ["local"],
  title: () =>
    "Local's API copies an app into a new app with its own history, which the Apps page then lists",
  proves: ["apps.copy-app/api-copy"],
  checkpoints: [
    {
      id: "listed",
      behavior: "apps.copy-app/api-copy",
      caption: "The copy is on the Apps page beside its original",
      unordered: appCards,
    },
  ],
});

export const commit = onHosts({
  prefix: "api-apps",
  name: "commit",
  selfHostBuildsApps: true,
  feature: "apps.source",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API saves source as a commit that history lists, without changing the active version, and refuses a stale base`,
  proves: ["apps.source/api-commit"],
});

export const deploy = onHosts({
  prefix: "api-apps",
  name: "deploy",
  selfHostBuildsApps: true,
  feature: "apps.deploy",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API deploys a commit into a new active version, and a source that does not build keeps the old one`,
  proves: ["apps.deploy/api-deploy"],
});

export const declared = [
  ...create.declared,
  ...list.declared,
  ...get.declared,
  ...rename.declared,
  ...remove.declared,
  ...copy.declared,
  ...commit.declared,
  ...deploy.declared,
];
