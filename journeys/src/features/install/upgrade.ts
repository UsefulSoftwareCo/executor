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
      id: "download-before-stop",
      outcome: "works",
      observed:
        "With npm, pnpm, Bun or Yarn, executor upgrade downloads and checks the new version while the background Executor keeps answering, and stops it only to switch.",
      proof:
        "executor service status answers on the old version during the download and on the new one afterwards. The version that ran and the one that was replaced stay on disk.",
    },
    {
      id: "failed-download-changes-nothing",
      outcome: "fails",
      observed:
        "When the new version can't be downloaded or its checksum is wrong, executor upgrade says so and changes nothing.",
      proof:
        "executor --version prints the same version as before, and the same background Executor still runs.",
    },
    {
      id: "installer-recognised",
      outcome: "works",
      observed:
        "Without --method, executor upgrade uses the package manager that installed it. When it can't tell, it installs nothing and prints the command for each one.",
      proof:
        "The output names the package manager's own command, and executor --version prints the new version.",
    },
    {
      id: "rollback-standalone",
      outcome: "works",
      observed:
        "executor upgrade --rollback switches a standalone install back to the version it ran before.",
      proof: "executor --version prints the previous version.",
    },
    {
      id: "older-version-cannot-open-data",
      outcome: "refuses",
      observed:
        "Rolling back or downgrading to a version that can't open the data is refused, also with --yes. The message says which versions can open it.",
      proof:
        "executor --version prints the same version as before, and the background Executor still runs.",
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
    {
      id: "executor-1-setup-stays",
      outcome: "works",
      observed:
        "With a stable executor from npm, a computer set up only with Executor 1 keeps running Executor 1 and says how to move. One that has neither runs Executor 2. One that has used both and has no saved choice runs Executor 2 and says at every start how to use either, until executor --v1 or --v2 is run.",
      proof: "executor --version prints the Executor 1 version, and the message is on stderr only.",
    },
    {
      id: "executor-major-chosen",
      outcome: "works",
      observed:
        "executor --v2 or --v1 switches the computer for good, and EXECUTOR_MAJOR switches one run.",
      proof: "The next plain executor command runs the version the flag chose.",
    },
    {
      id: "executor-1-command",
      outcome: "fails",
      observed:
        "A command that only Executor 1 has, such as executor tools, fails with a message that says so, which version is running and how to run it with Executor 1.",
      proof: "The message is on standard error, and standard output stays empty.",
    },
    {
      id: "beta-stays-on-executor-2",
      outcome: "works",
      observed: "A beta executor from npm runs Executor 2 even beside an Executor 1 setup.",
      proof: "executor --version prints the beta version, and nothing is recorded.",
    },
    {
      id: "executor-1-unavailable",
      outcome: "fails",
      observed:
        "When Executor 1 cannot be downloaded or its archive is not the released one, the command stops and says that the setup is unchanged.",
      proof: "The Executor 1 files are as before, and the next try can succeed.",
    },
  ],
};
