export type Channel = "beta" | "latest";

export const channelOf = (version: string): Channel =>
  version.includes("-beta.") ? "beta" : "latest";

export const releaseChannels = {
  beta: { npm: "beta", image: "beta", formula: "executor-beta", prerelease: true },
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

export const neverReleased: ReadonlyArray<string> = ["2.0.0"];

export const mainBranch = "main";
