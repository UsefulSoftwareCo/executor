import { onHosts, onHostsWithPage } from "./api-hosts.ts";

export const link = onHostsWithPage({
  prefix: "api-accounts",
  name: "link",
  selfHostBuildsApps: true,
  feature: "accounts.connect-account",
  hosts: ["local", "cloud", "self-host"],
  title: (host) =>
    `${host}'s API creates a connection link for an app's requirement, and reading the connection reports the account once the person submits the form`,
  proves: ["accounts.connect-account/api-connection-link"],
  checkpoints: [
    {
      id: "connected",
      behavior: "accounts.connect-account/api-connection-link",
      caption: "The person submitted the form the API's link opened",
    },
  ],
});

export const list = onHosts({
  prefix: "api-accounts",
  name: "list",
  feature: "accounts.browse-accounts",
  hosts: ["local", "cloud", "self-host"],
  selfHostBuildsApps: true,
  leavesOut: ["managed-app", "managed-account", "managed-link"],
  title: (host) =>
    `${host}'s API lists a connected account with its provider and without its credentials`,
  proves: ["accounts.browse-accounts/api-list"],
});

export const manage = onHostsWithPage({
  prefix: "api-accounts",
  name: "manage",
  feature: "accounts.manage-account",
  hosts: ["local", "cloud"],
  selfHostBuildsApps: true,
  title: (host) =>
    `${host}'s API renames and checks an account, which the dashboard shows, and disconnects it, which the dashboard no longer shows`,
  proves: ["accounts.manage-account/api-manage"],
  checkpoints: [
    {
      id: "renamed",
      behavior: "accounts.manage-account/api-manage",
      caption:
        "The dashboard shows the new name and the check's result: Local's Accounts page, and on Cloud and self-host the app's Accounts tab, since their Accounts page also lists the managed account",
    },
    {
      id: "removed",
      behavior: "accounts.manage-account/api-manage",
      caption: "The dashboard no longer shows the disconnected account",
    },
  ],
});

export const declared = [...link.declared, ...list.declared, ...manage.declared];
