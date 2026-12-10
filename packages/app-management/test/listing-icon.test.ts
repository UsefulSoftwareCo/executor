import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  appFiles,
  declaredIcon,
  listingName,
  withListingIconHost,
} from "../testing/listing-icon.ts";
import declarations from "./listing-icon.verifies.ts";

const drawn = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
const redrawn = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';
const iconTs = (svg: string) => `export const icons = ${JSON.stringify([{ svg }])};\n`;

const renamedAndDescribed = (label: string, icon: string) =>
  appFiles({
    name: listingName(label),
    icon,
    readme: `# ${label}\n\nWhat this app does.\n`,
    description: "Notes from the command line.",
    title: "Notes",
  });

tests(declarations, {
  "listing-of-a-rename-commit-keeps-the-built-icon": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const deployed = yield* host.deployed(
            "notes",
            appFiles({ name: "notes", icon: iconTs(drawn) }),
          );
          expect(host.builds.count).toBe(1);
          const renamedFiles = renamedAndDescribed("notes", iconTs(drawn));
          const renamed = yield* host.committed(deployed.app, deployed.commit, renamedFiles);
          expect(yield* host.publishedIcon(deployed.app, renamed, renamedFiles)).toBe(
            declaredIcon(iconTs(drawn)),
          );
          expect(host.builds.count).toBe(1);

          const changedFiles = renamedAndDescribed("notes", iconTs(redrawn));
          const changed = yield* host.committed(deployed.app, renamed, changedFiles);
          expect(yield* host.publishedIcon(deployed.app, changed, changedFiles)).toBe("none");
          expect(host.builds.count).toBe(1);
        }),
      ),
    { runs: 1 },
  ),
});
