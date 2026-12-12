import {
  listingScreenshotLimits,
  packageLabel,
  packageScope,
  publishingDomain,
  type PackageName,
  type PublicationListing,
} from "@executor-js/sdk";

export const listingTitle = (name: PackageName, listing: PublicationListing | undefined) =>
  listing?.title ??
  packageLabel(name)
    .split("-")
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(" ");

export const listingPublisher = (name: PackageName) => `@${packageScope(name)}`;

export const listingPublisherParts = (
  name: PackageName,
): { readonly primary: string; readonly suffix?: string } => {
  const scope = packageScope(name);
  const suffix = `.${publishingDomain}`;
  if (scope.endsWith(suffix) && scope.length > suffix.length) {
    return { primary: `@${scope.slice(0, -suffix.length)}`, suffix };
  }
  return { primary: `@${scope}` };
};

export const shortDescription = 40;

export type ListingPart = "icon" | "description" | "readme" | "screenshots" | "skills" | "preview";
export type ListingState = "present" | "short" | "missing";

export const listingLabels: Record<ListingPart, string> = {
  icon: "Icon",
  description: "Description",
  readme: "README",
  screenshots: "Screenshots",
  skills: "Skills",
  preview: "Interactive preview",
};

export interface ListingItem {
  readonly part: ListingPart;
  readonly state: ListingState;
}

export const isSkillsOnlyListing = (listing: PublicationListing) =>
  (listing.skills?.length ?? 0) > 0 && !listing.page && listing.screenshots.length === 0;

export const listingItems = (
  description: string | undefined,
  listing: PublicationListing,
): ReadonlyArray<ListingItem> => {
  const words = description?.trim() ?? "";
  const hasSkills = (listing.skills?.length ?? 0) > 0;
  const skillsOnly = isSkillsOnlyListing(listing);
  return [
    { part: "icon", state: listing.icon === undefined ? "missing" : "present" },
    {
      part: "description",
      state: words === "" ? "missing" : words.length < shortDescription ? "short" : "present",
    },
    { part: "readme", state: listing.readme ? "present" : "missing" },
    ...(hasSkills ? [{ part: "skills" as const, state: "present" as const }] : []),
    ...(!skillsOnly
      ? [
          {
            part: "screenshots" as const,
            state: listing.screenshots.length === 0 ? ("missing" as const) : ("present" as const),
          },
        ]
      : []),
    ...(listing.page
      ? [{ part: "preview" as const, state: listing.preview ? "present" : "missing" } as const]
      : []),
  ];
};

const fixes = (listing: PublicationListing): Record<ListingPart, string> => ({
  icon:
    listing.format === "v2"
      ? "Icon: add ui/icon.svg, a clean square SVG of at most 24 KB with no scripts, event handlers or links to other files."
      : 'Icon: declare an inline "data:image/svg+xml;base64,..." icon in defineApp({ icons }), then deploy so the build records it.',
  description:
    'Description: set "description" in package.json to one plain sentence that says what the app does for the person using it.',
  readme:
    "README: add a README.md written for people browsing Explore: what the app does, its main tools and a short example of it in action.",
  screenshots: `Screenshots: add up to ${listingScreenshotLimits.count} PNG, WebP or JPEG images (at most 2 MB each) under ui/public/screenshots/, named in display order, captured with clean demo data.`,
  skills:
    "Skills: add skills/<name>/SKILL.md files with YAML frontmatter (name and description) so Explore shows them in its interactive skill reader.",
  preview:
    'Interactive preview: add a root preview.ts (import * as Preview from "apps/preview") that seeds demo data, so Explore can run the page offline in the browser.',
});

export const listingPrompt = (input: {
  readonly app: { readonly name: string; readonly slug: string };
  readonly name: PackageName;
  readonly description: string | undefined;
  readonly listing: PublicationListing;
}) => {
  const { app, name, description, listing } = input;
  const items = listingItems(description, listing);
  const fix = fixes(listing);
  const todo = [
    ...items.flatMap((item) =>
      item.state === "missing"
        ? [fix[item.part]]
        : item.state === "short"
          ? [`${fix[item.part]} The current one is short: "${description?.trim()}".`]
          : [],
    ),
    ...(listing.title === undefined
      ? [
          `Title: Explore shows "${listingTitle(name, listing)}". Set "executor.title" in package.json if the app should be called something else.`,
        ]
      : []),
  ];
  const skillCount = listing.skills?.length ?? 0;
  const had: Record<ListingPart, string> = {
    icon: "an icon",
    description: "a description",
    readme: "a README",
    screenshots: `${listing.screenshots.length} ${listing.screenshots.length === 1 ? "screenshot" : "screenshots"}`,
    skills: `${skillCount} ${skillCount === 1 ? "skill" : "skills"}`,
    preview: "an interactive preview",
  };
  const present = items.filter((item) => item.state === "present").map((item) => had[item.part]);
  const format = listing.format === "v2" ? "an Apps v2 app" : "an Apps v1 app";
  const intro = `The Executor app "${app.name}" (slug ${app.slug}, published as ${name}) is ${format}. Polish how it looks on Explore before it is published.`;
  const skill =
    'First read the Executor app\'s app-publishing skill: skills({ app: "executor", name: "app-publishing" }). It has the exact file paths, limits' +
    (listing.format === "v2"
      ? ", privacy checks and preview.ts conventions."
      : " and privacy checks.");
  const reviewParts = [
    "the title",
    "description",
    "README",
    ...(isSkillsOnlyListing(listing) ? [] : ["screenshots"]),
    ...(skillCount > 0 ? ["skills"] : []),
    ...(listing.page ? ["preview"] : []),
  ];
  const reviewSummary = [reviewParts.slice(0, -1).join(", "), reviewParts.at(-1)]
    .filter(Boolean)
    .join(" and ");
  const task =
    todo.length === 0
      ? `Its listing already has ${[present.slice(0, -1).join(", "), present.at(-1)].filter(Boolean).join(" and ")}. Review ${reviewSummary} so they are accurate, current and free of personal or customer data, and improve anything that is stale or unclear.`
      : `Missing or worth improving:\n${todo.map((line) => `- ${line}`).join("\n")}`;
  return `${intro}

${skill}

${task}

Run the skill's privacy check, commit the changes to the app's source and deploy it so the build records its icon${listing.page ? " and preview" : ""}. Don't publish; I'll review the listing and publish it myself.`;
};
