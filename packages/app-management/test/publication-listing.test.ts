import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { AppId, PublicationReadiness, RegistryError, SourceCommit } from "@executor-js/sdk/core";
import {
  appFiles,
  declaredIcon,
  listingName,
  newFormatAppFiles,
  owner,
  screenshot,
  withListingIconHost,
} from "../testing/listing-icon.ts";
import declarations from "./publication-listing.verifies.ts";

const drawn = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
const iconTs = (svg: string) => `export const icons = ${JSON.stringify([{ svg }])};\n`;
const page = { path: "ui/index.html", content: "<!doctype html><div id=root></div>\n" };
const preview = {
  path: "preview.ts",
  content:
    'import * as Preview from "apps/preview";\n\nexport default Preview.define({ session: { id: "demo", name: "Demo", email: "demo@example.com" } });\n',
};

tests(declarations, {
  "v1-listing-reports-what-explore-shows": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const files = appFiles({
            name: listingName("notes"),
            icon: iconTs(drawn),
            readme: "# Notes\n\nKeep notes your agent can search.\n",
            description: "Keep notes your agent can search and update.",
            title: "Team Notes",
            version: "1.2.0",
            extra: [
              screenshot("ui/public/screenshots/02-detail.png"),
              screenshot("ui/public/screenshots/01-overview.png"),
            ],
          });
          const deployed = yield* host.deployed("notes", files);
          expect(yield* host.listing(deployed.app, deployed.commit, files)).toEqual({
            format: "v1",
            title: "Team Notes",
            version: "1.2.0",
            icon: { src: declaredIcon(iconTs(drawn)) },
            readme: true,
            screenshots: [
              "ui/public/screenshots/01-overview.png",
              "ui/public/screenshots/02-detail.png",
            ],
            page: false,
            preview: false,
          });

          const bare = appFiles({ name: listingName("notes"), icon: "export const icons = [];\n" });
          const changed = yield* host.committed(deployed.app, deployed.commit, bare);
          expect(yield* host.listing(deployed.app, changed, bare)).toEqual({
            format: "v1",
            readme: false,
            screenshots: [],
            page: false,
            preview: false,
          });
        }),
      ),
    { runs: 1 },
  ),
  "v2-listing-reports-its-icon-page-and-preview": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const files = newFormatAppFiles({
            name: listingName("board"),
            icon: drawn,
            manifest: { version: "2.0.0", executor: { title: "Board" } },
            extra: [page, preview, { path: "README.md", content: "# Board\n" }],
          });
          const created = yield* host.created("board", files);
          expect(yield* host.listing(created.app, created.commit, files)).toEqual({
            format: "v2",
            title: "Board",
            version: "2.0.0",
            icon: { src: declaredIcon(drawn) },
            readme: true,
            screenshots: [],
            page: true,
            preview: true,
          });

          const withoutPreview = newFormatAppFiles({ name: listingName("board"), extra: [page] });
          expect(yield* host.listing(created.app, undefined, withoutPreview)).toMatchObject({
            format: "v2",
            page: true,
            preview: false,
          });
          expect(
            (yield* host.listing(created.app, undefined, withoutPreview))?.icon,
          ).toBeUndefined();

          const emptyPreview = newFormatAppFiles({
            name: listingName("board"),
            manifest: { version: "not-semver" },
            extra: [page, { path: "preview.ts", content: "   \n" }],
          });
          const emptyListing = yield* host.listing(created.app, undefined, emptyPreview);
          expect(emptyListing).toMatchObject({
            format: "v2",
            page: true,
            preview: false,
          });
          expect(emptyListing?.version).toBeUndefined();

          const headless = newFormatAppFiles({
            name: listingName("board"),
            extra: [
              preview,
              {
                path: "skills/triage/SKILL.md",
                content:
                  "---\nname: triage\ndescription: >\n  Triage bugs\n  quickly.\n---\n\n# Triage\n",
              },
              {
                path: "skills/triage/checklist.md",
                content: "# Checklist\n",
              },
              {
                path: "skills/release/SKILL.md",
                content: `---\n"name" : release # the folder\nlicense: ${"Apache 2.0 or later. ".repeat(200)}\n'description':\tWrite release notes. # short\n---\n`,
              },
              {
                path: "skills/mismatch/SKILL.md",
                content: "---\nname: other\ndescription: Ignored.\n---\n",
              },
            ],
          });
          expect(yield* host.listing(created.app, undefined, headless)).toMatchObject({
            format: "v2",
            page: false,
            preview: false,
            skills: ["release", "triage"],
          });
          expect(host.builds.count).toBe(0);
        }),
      ),
    { runs: 1 },
  ),
  "listing-skills-use-full-source-and-block-oversize": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const skills = Array.from({ length: 67 }, (_, index) => `skill-${index + 10}`);
          const skillFiles = skills.map((name) => ({
            path: `skills/${name}/SKILL.md`,
            content: `---\nname: ${name}\ndescription: A skill.\n---\n`,
          }));
          const name = listingName("skill-pack");
          const ready = newFormatAppFiles({ name, extra: skillFiles });
          const created = yield* host.created("skill-pack", ready);
          expect((yield* host.listing(created.app, created.commit, ready))?.skills).toEqual(skills);

          const path = `skills/${skills.at(-1)}/notes.md`;
          const oversize = newFormatAppFiles({
            name,
            extra: [...skillFiles, { path, content: "é".repeat(32 * 1024) + "!" }],
          });
          const commit = SourceCommit.make(
            yield* host.committed(created.app, created.commit, oversize),
          );
          const input = {
            owner,
            app: AppId.make(created.app),
            namespace: "acme.executor.community",
            commit,
          };
          const readiness = yield* host.executor.publications.preview({
            ...input,
            files: oversize,
          });
          expect(Schema.encodeSync(PublicationReadiness)(readiness)).toEqual({
            status: "blocked",
            issue: {
              _tag: "PublicationIssue",
              reason: "skill-listing-limit",
              name: null,
              skillLimit: { kind: "file-bytes", path },
            },
            suggestedName: name,
          });
          const error = yield* host.executor.publications.publish(input).pipe(Effect.flip);
          expect(error).toBeInstanceOf(RegistryError);
          expect(Schema.encodeSync(RegistryError)(error as RegistryError)).toMatchObject({
            reason: "skill-listing-limit",
            skillLimit: { kind: "file-bytes", path },
          });
          expect(error.message).toBe(
            `Reduce ${path} to 64 KiB or less, or move it outside the skill directory.`,
          );
        }),
      ),
    { runs: 1 },
  ),
  "listing-screenshots-follow-the-registry": property(
    {},
    () =>
      withListingIconHost((host) =>
        Effect.gen(function* () {
          const shots = ["05", "03", "01", "06", "02", "04"].map((index) =>
            screenshot(`ui/public/screenshots/${index}.png`),
          );
          const files = newFormatAppFiles({
            name: listingName("gallery"),
            extra: [
              ...shots,
              screenshot("ui/public/screenshots/00-huge.png", 2 * 1024 * 1024 + 1),
              { path: "ui/public/screenshots/notes.txt", content: "not an image" },
            ],
          });
          const created = yield* host.created("gallery", files);
          expect((yield* host.listing(created.app, created.commit, files))?.screenshots).toEqual([
            "ui/public/screenshots/01.png",
            "ui/public/screenshots/02.png",
            "ui/public/screenshots/03.png",
            "ui/public/screenshots/04.png",
          ]);

          const bogus = newFormatAppFiles({
            name: listingName("gallery"),
            extra: [
              {
                path: "ui/public/screenshots/01-fake.png",
                content: "not actually a png file at all",
              },
              screenshot("ui/public/screenshots/02-real.png"),
            ],
          });
          expect((yield* host.listing(created.app, undefined, bogus))?.screenshots).toEqual([
            "ui/public/screenshots/02-real.png",
          ]);

          const declared = newFormatAppFiles({
            name: listingName("gallery"),
            manifest: {
              executor: {
                screenshots: [
                  { path: "./ui/public/screenshots/04.png", alt: "Detail" },
                  "ui/public/screenshots/missing.png",
                  42,
                  "ui/public/screenshots/02.png",
                ],
              },
            },
            extra: shots,
          });
          expect((yield* host.listing(created.app, undefined, declared))?.screenshots).toEqual([
            "ui/public/screenshots/04.png",
            "ui/public/screenshots/02.png",
          ]);
        }),
      ),
    { runs: 1 },
  ),
});
