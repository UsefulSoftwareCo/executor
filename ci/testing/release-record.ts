export const repository = "owner/repository";

export interface PublishedBeta {
  readonly version: string;
  readonly commit: string;
  readonly attempt: number;
}

export const publishedRecord = ({ version, commit, attempt }: PublishedBeta) => ({
  format: 1,
  requirement: "release-duration",
  destination: "public",
  commit,
  version,
  path: "inline",
  triggeredAt: `2027-01-0${attempt}T00:00:00Z`,
  outcome: "published",
  phases: [],
  surfaces: [],
  retries: [],
  notarization: [],
  run: `https://github.com/${repository}/actions/runs/${version.includes("-beta.") ? 7 : 6}/attempts/${attempt}`,
});
