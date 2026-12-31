import { olderReleases, type Journey, type OlderRelease } from "../contracts/journey.ts";

const shared = {
  feature: "install.update-keeps-data",
  agent: "browser",
  proves: [
    "install.update-keeps-data/apps-and-accounts-stay",
    "install.update-keeps-data/agents-and-activity-stay",
  ],
  checkpoints: [
    {
      id: "linked",
      behavior: "install.update-keeps-data/apps-and-accounts-stay",
      caption: "The app still has the account that was linked before the update",
    },
    {
      id: "activity",
      behavior: "install.update-keeps-data/agents-and-activity-stay",
      caption: "Activity lists the call made before the update beside the ones made after it",
    },
  ],
} as const;

const title = (server: string, release: OlderRelease) =>
  `Data that ${server} saved on ${release.replace("-", " ")} opens in this version with its apps, accounts and activity`;

export const onLocal = olderReleases.map(
  (olderData) =>
    ({
      ...shared,
      id: `older-data.local-${olderData}`,
      title: title("Local", olderData),
      surface: "local-web",
      instance: "local",
      olderData,
    }) as const satisfies Journey,
);

export const onSelfHost = olderReleases.map(
  (olderData) =>
    ({
      ...shared,
      id: `older-data.self-host-${olderData}`,
      title: title("a self-hosted server", olderData),
      surface: "self-host-web",
      instance: "self-host",
      olderData,
    }) as const satisfies Journey,
);
