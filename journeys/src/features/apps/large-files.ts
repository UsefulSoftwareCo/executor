import type { Feature } from "../../contracts/feature.ts";
import { cli, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.large-files",
  title: "Large files",
  summary: "Save an app whose folder holds large images, videos or other binary files.",
  reaches: [
    reach(
      "cli",
      ["Run executor apps create, commit or deploy with --files"],
      [cli("executor apps create"), cli("executor apps commit"), cli("executor apps deploy")],
    ),
  ],
  behaviors: [
    {
      id: "large-binary-files",
      outcome: "works",
      observed:
        "Saving a folder, or a JSON file of base64 contents, with a binary file of several megabytes stores the file's exact bytes.",
      proof: "executor apps source --out writes the same bytes back.",
      surfaces: ["cli"],
    },
  ],
};
