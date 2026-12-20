import type { Feature } from "../../contracts/feature.ts";
import { reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.install-cli",
  title: "Install the CLI",
  summary: "Install the executor command with one line in a terminal, on macOS, Linux or Windows.",
  reaches: [
    reach(
      "docs",
      ["Docs", "Run the install command it shows: curl -fsSL with install.sh piped to sh"],
      [route("/docs/install.sh")],
    ),
    reach(
      "docs",
      ["Docs", "On Windows, run the PowerShell command with install.ps1"],
      [route("/docs/install.ps1")],
    ),
  ],
  behaviors: [
    {
      id: "one-line-install",
      outcome: "works",
      observed: "The install command downloads the newest release and puts executor on the path.",
      proof: "executor --version prints the installed version in a new terminal.",
    },
    {
      id: "chosen-version",
      outcome: "works",
      observed:
        "Passing a version to the install script installs that release instead of the newest.",
      proof: "executor --version prints the chosen version.",
    },
    {
      id: "unsupported-system-refused",
      outcome: "refuses",
      observed:
        "On a system Executor has no build for, such as a musl Linux like Alpine, the script stops and says why.",
      proof: "executor is not installed afterwards.",
    },
    {
      id: "failed-download-stops",
      outcome: "fails",
      observed:
        "When the release cannot be read or downloaded, the script stops with a message saying what failed.",
      proof: "The previously installed version, if any, still runs.",
    },
  ],
};
