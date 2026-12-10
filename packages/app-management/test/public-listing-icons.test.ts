import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  appFiles,
  declaredIcon,
  listingName,
  withListingIconHost,
} from "../testing/public-listing-icons.ts";
import declarations from "./public-listing-icons.verifies.ts";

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
          const renamed = yield* host.committed(
            deployed.app,
            deployed.commit,
            renamedAndDescribed("notes", iconTs(drawn)),
          );
          yield* host.publish(deployed.app, renamed);
          expect(yield* host.icon(listingName("notes"), renamed)).toBe(declaredIcon(iconTs(drawn)));
          expect(host.builds.count).toBe(1);

          const changed = yield* host.committed(
            deployed.app,
            renamed,
            renamedAndDescribed("notes", iconTs(redrawn)),
          );
          yield* host.publish(deployed.app, changed);
          expect(yield* host.icon(listingName("notes"), changed)).toBe("refused: not-found");
          expect(host.builds.count).toBe(1);
        }),
      ),
    { runs: 1 },
  ),
  "listing-icon-backfill-writes-only-when-applied": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const notes = yield* host.deployed(
            "notes",
            appFiles({ name: "notes", icon: iconTs(drawn) }),
          );
          const notesListed = yield* host.committed(
            notes.app,
            notes.commit,
            renamedAndDescribed("notes", iconTs(drawn)),
          );
          yield* host.publish(notes.app, notesListed);
          const other = yield* host.deployed(
            "other",
            appFiles({ name: "other", icon: iconTs(drawn) }),
          );
          const otherListed = yield* host.committed(
            other.app,
            other.commit,
            renamedAndDescribed("other", iconTs(redrawn)),
          );
          yield* host.publish(other.app, otherListed);
          yield* host.forget;
          expect(yield* host.icon(listingName("notes"), notesListed)).toBe("refused: not-found");

          const report = yield* host.dataStep("report");
          expect(report.outcomes).toEqual([
            { item: listingName("notes"), outcome: "would_record" },
            { item: listingName("other"), outcome: "no_icon" },
          ]);
          expect(yield* host.icon(listingName("notes"), notesListed)).toBe("refused: not-found");

          const applied = yield* host.dataStep("apply");
          expect(applied.outcomes).toEqual([
            { item: listingName("notes"), outcome: "recorded" },
            { item: listingName("other"), outcome: "no_icon" },
          ]);
          expect(yield* host.icon(listingName("notes"), notesListed)).toBe(
            declaredIcon(iconTs(drawn)),
          );
          expect(yield* host.icon(listingName("other"), otherListed)).toBe("refused: not-found");

          const builtin = yield* host.deployed("executor", [
            {
              path: "package.json",
              content: `${JSON.stringify({ name: listingName("executor"), description: "Executor" })}\n`,
            },
            {
              path: "index.ts",
              content: 'export const wellKnownSkills = "/.well-known/agent-skills/index.json";\n',
            },
            { path: "openapi.json", content: "{}\n" },
            { path: "provider.ts", content: 'export const provider = { name: "Executor" };\n' },
          ]);
          yield* host.publish(builtin.app, builtin.commit);

          const migrationReport = yield* host.migrationStep("report");
          expect(migrationReport.outcomes).toEqual([
            { item: listingName("executor"), outcome: "skipped-default" },
            { item: listingName("notes"), outcome: "would-migrate" },
            { item: listingName("other"), outcome: "would-migrate" },
          ]);
          expect(yield* host.packageRegistry.explore()).toEqual([]);

          const migrated = yield* host.migrationStep("apply");
          expect(migrated.outcomes).toEqual([
            { item: listingName("executor"), outcome: "skipped-default" },
            { item: listingName("notes"), outcome: "migrated" },
            { item: listingName("other"), outcome: "migrated" },
          ]);
          const explored = yield* host.packageRegistry.explore();
          expect(explored.map((entry) => [entry.name, entry.version])).toEqual([
            [listingName("notes"), "0.1.0"],
            [listingName("other"), "0.1.0"],
          ]);
          const migratedNotes = explored.find((entry) => entry.name === listingName("notes"));
          expect(migratedNotes?.icon?.mimeType).toBe("image/svg+xml");
          expect(migratedNotes?.readme?.mimeType).toBe("text/markdown");
          expect(migratedNotes?.title).toBe("Notes");
          const migratedOther = explored.find((entry) => entry.name === listingName("other"));
          expect(migratedOther?.icon).toBeUndefined();
          expect(migratedOther?.readme?.mimeType).toBe("text/markdown");
        }),
      ),
    { runs: 1 },
  ),
});
