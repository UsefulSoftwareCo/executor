import { onBoth } from "./hosted-pair.ts";

export const archive = onBoth({
  prefix: "fork-organization-archive",
  name: "archive",
  feature: "organizations.organization-settings",
  title: (product) =>
    `On ${product}, an owner archives the organization: it shows an archived banner and leaves the organization menu, the command bar and the restored home`,
  proves: ["organizations.organization-settings/archive"],
  checkpoints: [
    {
      id: "archived",
      behavior: "organizations.organization-settings/archive",
      caption:
        "After confirming, every page carries an archived banner and Settings offers Unarchive",
    },
    {
      id: "menu",
      behavior: "organizations.organization-settings/archive",
      caption:
        "The organization menu lists the other organization and All organizations, not the archived one",
    },
  ],
});

export const unarchive = onBoth({
  prefix: "fork-organization-archive",
  name: "unarchive",
  feature: "organizations.organization-settings",
  title: (product) =>
    `On ${product}, an owner unarchives an archived organization and its banner goes away`,
  proves: ["organizations.organization-settings/unarchive"],
  checkpoints: [
    {
      id: "unarchived",
      behavior: "organizations.organization-settings/unarchive",
      caption: "Unarchive removes the banner and Settings offers Archive again",
    },
  ],
});

export const ownerOnly = onBoth({
  prefix: "fork-organization-archive",
  name: "owner-only",
  feature: "organizations.organization-settings",
  title: (product) =>
    `On ${product}, a member is told only an owner can archive or unarchive the organization`,
  proves: ["organizations.organization-settings/archive-owner-only"],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.organization-settings/archive-owner-only",
      caption: "Settings tells a member that only an organization owner can archive it",
    },
  ],
});

export const list = onBoth({
  prefix: "fork-organization-archive",
  name: "list",
  feature: "organizations.organizations-list",
  title: (product) =>
    `On ${product}, All organizations lists active and archived organizations apart, and an archived one still opens`,
  proves: ["organizations.organizations-list/list-active-and-archived"],
  checkpoints: [
    {
      id: "listed",
      behavior: "organizations.organizations-list/list-active-and-archived",
      caption: "The archived organization is listed under Archived and the other under Active",
    },
  ],
});

const consentPair = onBoth({
  prefix: "fork-organization-archive",
  name: "consent",
  feature: "connections.fork-archived-organization",
  title: (product) =>
    `On ${product}, an MCP client's sign-in names only the organization that is not archived`,
  proves: ["connections.fork-archived-organization/consent-skips-archived"],
  checkpoints: [
    {
      id: "consent",
      behavior: "connections.fork-archived-organization/consent-skips-archived",
      caption: "The archived organization is absent from the sign-in, and the active one is named",
    },
  ],
});
export const consent = {
  selfHost: { ...consentPair.selfHost, client: "oauth" },
  cloud: { ...consentPair.cloud, client: "oauth" },
} as const;

export const tokenScope = onBoth({
  prefix: "fork-organization-archive",
  name: "token-scope",
  feature: "connections.fork-archived-organization",
  title: (product) =>
    `On ${product}, Create token offers the organization that is not archived and Full account, not the archived one`,
  proves: ["connections.fork-archived-organization/token-scope-skips-archived"],
  checkpoints: [
    {
      id: "scopes",
      behavior: "connections.fork-archived-organization/token-scope-skips-archived",
      caption: "The scope choices are the active organization and Full account",
    },
  ],
});

export const frontPage = onBoth({
  prefix: "fork-organization-archive",
  name: "front-page",
  feature: "connections.fork-archived-organization",
  title: (product) =>
    `On ${product}, the brand link on an account page opens the active organization, not the archived one remembered last`,
  proves: ["connections.fork-archived-organization/front-page-skips-archived"],
  checkpoints: [
    {
      id: "opened",
      behavior: "connections.fork-archived-organization/front-page-skips-archived",
      caption: "The active organization opens without an archived banner",
    },
  ],
});
