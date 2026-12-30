import {
  PackageName,
  PublisherHandle,
  packageLabel,
  packageScope,
  parseRegistryListingSegments,
  parseRegistryPublisherSegment,
  publishingDomain,
  registryPublicationPath,
} from "@executor-js/sdk/core";
import { Option, Schema } from "effect";
import { canParseUrl } from "@executor-js/utils/url";

export const ExploreAsset = Schema.Struct({
  cid: Schema.String,
  size: Schema.Int,
  mimeType: Schema.String,
  url: Schema.String,
});
export type ExploreAsset = typeof ExploreAsset.Type;

export const ExploreAspectRatio = Schema.Struct({
  width: Schema.Int,
  height: Schema.Int,
});
export type ExploreAspectRatio = typeof ExploreAspectRatio.Type;

export const ExploreScreenshot = Schema.Struct({
  cid: Schema.String,
  size: Schema.Int,
  mimeType: Schema.String,
  url: Schema.String,
  alt: Schema.optional(Schema.String),
  aspectRatio: Schema.optional(ExploreAspectRatio),
});
export type ExploreScreenshot = typeof ExploreScreenshot.Type;

export const ExploreCatalogTemplate = Schema.Struct({
  entry: Schema.String,
  source: Schema.String,
});
export type ExploreCatalogTemplate = typeof ExploreCatalogTemplate.Type;

export const ExploreSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  files: Schema.Array(Schema.String),
  url: Schema.String,
});
export type ExploreSkill = typeof ExploreSkill.Type;

export const ExploreListing = Schema.Struct({
  name: PackageName,
  handle: Schema.String,
  did: Schema.String,
  version: Schema.String,
  cid: Schema.String,
  integrity: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.String,
  publishedAt: Schema.String,
  commit: Schema.optional(Schema.String),
  icon: Schema.optional(ExploreAsset),
  readme: Schema.optional(ExploreAsset),
  screenshots: Schema.optional(Schema.Array(ExploreScreenshot)),
  skills: Schema.optional(Schema.Array(ExploreSkill)),
  catalog: Schema.optional(ExploreCatalogTemplate),
  previewUrl: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ExploreListing = typeof ExploreListing.Type;

const isAllowedAssetUrl = (raw: string, allowedOrigin?: string): URL | undefined => {
  if (!canParseUrl(raw)) return undefined;
  const url = new URL(raw);
  if (allowedOrigin !== undefined && canParseUrl(allowedOrigin)) {
    const allowed = new URL(allowedOrigin);
    if (url.origin !== allowed.origin) return undefined;
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  }
  return url.protocol === "https:" ? url : undefined;
};

export function explorePreviewUrl(
  listing: ExploreListing,
  allowedOrigin?: string,
): string | undefined {
  const raw = listing.previewUrl;
  if (raw === undefined || raw === null) return undefined;
  return isAllowedAssetUrl(raw, allowedOrigin)?.href;
}

const isSafeRelativeSkillPath = (file: string): boolean => {
  if (file === "" || file.startsWith("/") || file.includes("\\") || file.includes("\0"))
    return false;
  return file.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
};

export function exploreSkillFileUrl(
  skill: ExploreSkill,
  file: string,
  allowedOrigin?: string,
): string | undefined {
  if (!skill.files.includes(file) || !isSafeRelativeSkillPath(file)) return undefined;
  const base = isAllowedAssetUrl(skill.url, allowedOrigin);
  if (base === undefined || !base.pathname.startsWith("/api/registry/skill/")) return undefined;
  const encoded = file.split("/").map(encodeURIComponent).join("/");
  const prefix = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
  const resolved = new URL(`${prefix}${encoded}`, base.origin);
  if (resolved.origin !== base.origin || !resolved.pathname.startsWith(prefix)) return undefined;
  return isAllowedAssetUrl(resolved.href, allowedOrigin)?.href;
}

export function isSkillsOnlyListing(listing: ExploreListing): boolean {
  return (
    (listing.skills?.length ?? 0) > 0 &&
    (listing.previewUrl === undefined || listing.previewUrl === null) &&
    (listing.screenshots?.length ?? 0) === 0
  );
}

export function formatLabelTitle(label: string): string {
  return label
    .split("-")
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(" ");
}

export function formatPublicationTitle(listing: ExploreListing): string {
  const trimmed = listing.title?.trim();
  return trimmed !== undefined && trimmed !== ""
    ? trimmed
    : formatLabelTitle(packageLabel(listing.name));
}

export const popularCatalogEntries: ReadonlyArray<string> = [
  "gmail",
  "google-calendar",
  "google-drive",
  "google-docs",
  "google-sheets",
  "linear",
  "slack",
  "github",
  "notion",
  "stripe",
  "figma",
  "vercel",
  "discord",
  "jira",
  "hubspot",
  "shopify",
  "supabase",
  "cloudflare",
  "posthog",
  "sentry",
  "airtable",
  "asana",
  "twilio",
  "intercom",
  "zendesk",
  "attio",
  "datadog",
  "planetscale",
  "resend",
  "cal",
];

const popularRank = new Map(popularCatalogEntries.map((entry, index) => [entry, index]));

const isOfficialListing = (listing: ExploreListing) =>
  listing.catalog === undefined && listing.handle === "executor.sh";

const isFeaturedListing = (listing: ExploreListing) => {
  if (listing.title !== undefined && listing.title.trim() !== "") return true;
  return listing.description.trim() !== "" && packageLabel(listing.name) !== "executor";
};

const hasShowcaseMedia = (listing: ExploreListing) =>
  (listing.screenshots !== undefined && listing.screenshots.length > 0) ||
  (listing.skills !== undefined && listing.skills.length > 0);

export const exploreTiers = {
  flagshipWithScreenshots: 0,
  flagship: 1,
  community: 2,
  popularTemplate: 3,
  unfeaturedCommunity: 4,
  template: 5,
} as const;

export function exploreTier(listing: ExploreListing): number {
  if (listing.catalog !== undefined)
    return popularRank.has(listing.catalog.entry)
      ? exploreTiers.popularTemplate
      : exploreTiers.template;
  if (isOfficialListing(listing))
    return hasShowcaseMedia(listing) ? exploreTiers.flagshipWithScreenshots : exploreTiers.flagship;
  return isFeaturedListing(listing) ? exploreTiers.community : exploreTiers.unfeaturedCommunity;
}

const titleOrder = new Intl.Collator("en", { sensitivity: "base", numeric: true });

type RankedListing<L extends ExploreListing = ExploreListing> = {
  readonly listing: L;
  readonly title: string;
  readonly tier: number;
  readonly popular: number;
  readonly match: number;
};

const withinTier = (left: RankedListing, right: RankedListing) => {
  if (left.listing.catalog !== undefined && right.listing.catalog !== undefined)
    return left.popular - right.popular || titleOrder.compare(left.title, right.title);
  return right.listing.publishedAt.localeCompare(left.listing.publishedAt);
};

const searchMatch = (listing: ExploreListing, title: string, needle: string) => {
  const lowerTitle = title.toLowerCase();
  const label = packageLabel(listing.name).toLowerCase();
  if (lowerTitle === needle || label === needle) return 0;
  if (lowerTitle.startsWith(needle) || label.startsWith(needle)) return 1;
  const skillText = (listing.skills ?? [])
    .map((skill) => `${skill.name} ${skill.description}`)
    .join(" ")
    .toLowerCase();
  return `${lowerTitle} ${listing.name.toLowerCase()} ${listing.description.toLowerCase()} ${skillText}`.includes(
    needle,
  )
    ? 2
    : undefined;
};

export function rankExplorePublications<L extends ExploreListing>(
  listings: ReadonlyArray<L>,
  query: string,
): {
  readonly featured: ReadonlyArray<L>;
  readonly rest: ReadonlyArray<L>;
} {
  const needle = query.trim().toLowerCase();
  const ranked = listings.flatMap((listing): ReadonlyArray<RankedListing<L>> => {
    const title = formatPublicationTitle(listing);
    const match = needle === "" ? 0 : searchMatch(listing, title, needle);
    if (match === undefined) return [];
    const popular =
      listing.catalog === undefined
        ? popularCatalogEntries.length
        : (popularRank.get(listing.catalog.entry) ?? popularCatalogEntries.length);
    return [{ listing, title, tier: exploreTier(listing), popular, match }];
  });
  const sorted = ranked.toSorted(
    (left, right) => left.match - right.match || left.tier - right.tier || withinTier(left, right),
  );
  if (needle !== "") return { featured: sorted.map((item) => item.listing), rest: [] };
  return {
    featured: sorted
      .filter((item) => item.tier <= exploreTiers.popularTemplate)
      .map((item) => item.listing),
    rest: sorted
      .filter((item) => item.tier > exploreTiers.popularTemplate)
      .map((item) => item.listing),
  };
}

export function buildInstallPrompt(listing: ExploreListing, siteOrigin: string): string {
  const title = formatPublicationTitle(listing);
  if (listing.catalog !== undefined)
    return `Install the Executor app ${title} from Executor's app catalog: call the Executor app's apps.install with entry "${listing.catalog.entry}". Its source is published at ${listing.catalog.source}; inspect it before installing or connecting any accounts.`;
  const url = new URL(registryPublicationPath(listing.name), siteOrigin).href;
  return `Install the Executor app ${title} (${listing.name}@${listing.version}) from ${url}. Review it first before installing or connecting any accounts.`;
}

export const explorePageSize = 33;

export const publisherSearchThreshold = 12;

export const ExploreProfileBootstrap = Schema.Struct({
  handle: PublisherHandle,
  count: Schema.Int,
  listings: Schema.Array(ExploreListing),
});
export type ExploreProfileBootstrap = typeof ExploreProfileBootstrap.Type;

export const officialPublisherHandle = "executor.sh";

export const catalogPublisherHandle = `executor.${publishingDomain}`;

export type PublisherKind = "official" | "catalog" | "community" | "domain";

export function publisherDisplay(handle: string): {
  readonly name: string;
  readonly kind: PublisherKind;
} {
  const suffix = `.${publishingDomain}`;
  if (handle === officialPublisherHandle) return { name: handle, kind: "official" };
  if (handle === catalogPublisherHandle) return { name: handle, kind: "catalog" };
  if (handle.endsWith(suffix)) return { name: handle, kind: "community" };
  return { name: handle, kind: "domain" };
}

export function publisherListings<L extends ExploreListing>(
  listings: ReadonlyArray<L>,
  handle: string,
): ReadonlyArray<L> {
  return listings.filter((listing) => packageScope(listing.name) === handle);
}

export function rankPublisherListings<L extends ExploreListing>(
  listings: ReadonlyArray<L>,
  handle: string,
  query: string,
): ReadonlyArray<L> {
  const { featured, rest } = rankExplorePublications(publisherListings(listings, handle), query);
  return [...featured, ...rest];
}

export function publisherCountLabel(handle: string, count: number): string {
  const noun = publisherDisplay(handle).kind === "catalog" ? "catalog template" : "published app";
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

const reservedExploreSegments = new Set(["detail", "profile", "index.html"]);

export function publisherRouteSegment(segment: string): Option.Option<PublisherHandle> {
  return Option.liftThrowable(decodeURIComponent)(segment).pipe(
    Option.filter(
      (decoded) => !decoded.includes("/") && !reservedExploreSegments.has(decoded.toLowerCase()),
    ),
    Option.flatMap(() => parseRegistryPublisherSegment(segment)),
  );
}

export function publicAppsLocation(
  pathname: string,
):
  | { readonly kind: "directory" }
  | { readonly kind: "app"; readonly name: PackageName }
  | { readonly kind: "publisher"; readonly handle: PublisherHandle }
  | { readonly kind: "invalid" } {
  if (
    pathname === "/explore" ||
    pathname === "/explore/" ||
    pathname === "/apps" ||
    pathname === "/apps/"
  )
    return { kind: "directory" };
  const single = /^\/(?:explore|apps)\/([^/]+)\/?$/.exec(pathname)?.[1];
  if (single !== undefined) {
    const handle = publisherRouteSegment(single);
    return Option.isSome(handle)
      ? { kind: "publisher", handle: handle.value }
      : { kind: "invalid" };
  }
  if (pathname === "/explore/detail/index.html" || pathname === "/apps/detail/index.html")
    return { kind: "invalid" };
  const match = /^\/(?:explore|apps)\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  const rawScope = match?.[1];
  const rawApp = match?.[2];
  if (rawScope === undefined || rawApp === undefined) return { kind: "invalid" };
  const name = parseRegistryListingSegments(rawScope, rawApp);
  return Option.isSome(name) ? { kind: "app", name: name.value } : { kind: "invalid" };
}
