import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  listingItems,
  listingPrompt,
  listingPublisher,
  listingPublisherParts,
} from "@executor-js/ui/contracts/publish-listing";
import declarations from "./publish-listing.verifies.ts";

const app = { name: "Release Notes", slug: "release-notes" };
const name = "@acme.executor.community/release-notes";
const icon = { src: "data:image/svg+xml;base64,PHN2Zy8+" };
const skill = 'skills({ app: "executor", name: "app-publishing" })';

tests(declarations, {
  "prompt-names-what-the-listing-lacks": property(
    {},
    () =>
      Effect.sync(() => {
        expect(listingPublisher(name)).toBe("@acme.executor.community");
        expect(listingPublisherParts(name)).toEqual({
          primary: "@acme",
          suffix: ".executor.community",
        });
        expect(listingPublisherParts("@executor.sh/board")).toEqual({
          primary: "@executor.sh",
        });
        const v1 = {
          format: "v1" as const,
          readme: false,
          screenshots: [],
          page: false,
          preview: false,
        };
        expect(listingItems(undefined, v1).map((item) => [item.part, item.state])).toEqual([
          ["icon", "missing"],
          ["description", "missing"],
          ["readme", "missing"],
          ["screenshots", "missing"],
        ]);
        const legacy = listingPrompt({ app, name, description: undefined, listing: v1 });
        expect(legacy).toContain('"Release Notes" (slug release-notes, published as');
        expect(legacy).toContain("an Apps v1 app");
        expect(legacy).toContain(skill);
        expect(legacy).toContain("defineApp({ icons })");
        expect(legacy).toContain('set "description" in package.json');
        expect(legacy).toContain("README.md");
        expect(legacy).toContain("ui/public/screenshots/");
        expect(legacy).toContain('Explore shows "Release Notes"');
        expect(legacy).not.toContain("preview.ts");
        expect(legacy).not.toContain("ui/icon.svg");

        const v2 = {
          format: "v2" as const,
          title: "Release Notes",
          readme: true,
          screenshots: ["ui/public/screenshots/01.png"],
          page: true,
          preview: false,
        };
        expect(listingItems("Notes.", v2).map((item) => [item.part, item.state])).toEqual([
          ["icon", "missing"],
          ["description", "short"],
          ["readme", "present"],
          ["screenshots", "present"],
          ["preview", "missing"],
        ]);
        const next = listingPrompt({ app, name, description: "Notes.", listing: v2 });
        expect(next).toContain("an Apps v2 app");
        expect(next).toContain(skill);
        expect(next).toContain("add ui/icon.svg");
        expect(next).toContain('The current one is short: "Notes."');
        expect(next).toContain("add a root preview.ts");
        expect(next).not.toContain("defineApp");
        expect(next).not.toContain("add a README.md");
        expect(next).not.toContain("Explore shows");
      }),
    { runs: 1 },
  ),
  "complete-listing-asks-for-review": property(
    {},
    () =>
      Effect.sync(() => {
        const listing = {
          format: "v2" as const,
          title: "Release Notes",
          version: "1.0.0",
          icon,
          readme: true,
          screenshots: ["ui/public/screenshots/01.png"],
          page: true,
          preview: true,
        };
        const description = "Turn merged pull requests into release notes your team can edit.";
        expect(listingItems(description, listing).every((item) => item.state === "present")).toBe(
          true,
        );
        const prompt = listingPrompt({ app, name, description, listing });
        expect(prompt).toContain(skill);
        expect(prompt).toContain(
          "Its listing already has an icon, a description, a README, 1 screenshot and an interactive preview.",
        );
        expect(prompt).not.toContain("Missing or worth improving");
        expect(prompt).toContain("Don't publish");

        const skillsOnly = {
          format: "v2" as const,
          title: "Release Skills",
          version: "1.0.0",
          icon,
          readme: true,
          screenshots: [],
          skills: ["deploy-checks", "incident-triage"],
          page: false,
          preview: false,
        };
        expect(
          listingItems(description, skillsOnly).map((item) => [item.part, item.state]),
        ).toEqual([
          ["icon", "present"],
          ["description", "present"],
          ["readme", "present"],
          ["skills", "present"],
        ]);
        const skillsPrompt = listingPrompt({ app, name, description, listing: skillsOnly });
        expect(skillsPrompt).toContain("2 skills");
        expect(skillsPrompt).toContain("Review the title, description, README and skills");
        expect(skillsPrompt).not.toContain("screenshots");

        const mixed = {
          ...listing,
          skills: ["deploy-checks"],
        };
        const mixedPrompt = listingPrompt({ app, name, description, listing: mixed });
        expect(mixedPrompt).toContain(
          "Review the title, description, README, screenshots, skills and preview",
        );
      }),
    { runs: 1 },
  ),
});
