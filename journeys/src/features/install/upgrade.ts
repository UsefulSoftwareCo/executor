import type { Feature } from "../../contracts/feature.ts";
import { cli, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.upgrade",
  title: "Upgrade Executor",
  summary:
    "Install the newest release, or a chosen one, over the current CLI installation, and switch back if needed.",
  reaches: [
    reach(
      "cli",
      ["Run executor upgrade, optionally with a version, --method, --yes or --rollback"],
      [cli("executor upgrade")],
    ),
  ],
  behaviors: [
    {
      id: "upgrade-to-newest",
      outcome: "works",
      observed: "executor upgrade installs the newest release on the installation's channel.",
      proof: "executor --version prints the new version.",
    },
    {
      id: "upgrade-to-version",
      outcome: "works",
      observed: "executor upgrade with a version installs exactly that release.",
      proof: "executor --version prints the requested version.",
    },
    {
      id: "rollback-standalone",
      outcome: "works",
      observed:
        "executor upgrade --rollback switches a standalone install back to the version it ran before.",
      proof: "executor --version prints the previous version.",
    },
    {
      id: "downgrade-needs-confirmation",
      outcome: "refuses",
      observed: "Downgrading without a terminal and without --yes is refused.",
      proof: "executor --version still prints the version from before the command.",
    },
    {
      id: "unknown-release-refused",
      outcome: "refuses",
      observed: "Asking for a release that does not exist is refused with a message naming it.",
      proof: "The installed version is unchanged.",
    },
    {
      id: "outdated-cli-notice",
      outcome: "works",
      observed: "When a command fails and a newer CLI release exists, the error says so.",
      proof: "The failure output includes the newer version to upgrade to.",
    },
  ],
};
