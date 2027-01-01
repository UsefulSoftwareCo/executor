import { releaseChannel, type ReleaseChannel } from "@executor-js/utils/release-version";

export type Channel = ReleaseChannel;

export const channelOf: (version: string) => Channel = releaseChannel;

export const isPreview = (version: string) => version.includes("-beta.");

export const releaseChannels = {
  beta: { npm: "beta", image: "beta", formula: "executor-beta", prerelease: true },
  next: { npm: "next", image: "next", formula: "executor-next", prerelease: true },
  latest: { npm: "latest", image: "2", formula: "executor", prerelease: false },
} as const satisfies Readonly<
  Record<
    Channel,
    {
      readonly npm: string;
      readonly image: string;
      readonly formula: string;
      readonly prerelease: boolean;
    }
  >
>;

export const previewChannels = ["beta", "next"] as const satisfies ReadonlyArray<Channel>;

export const neverReleased: ReadonlyArray<string> = ["2.0.0"];

export const mainBranch = "main";
