import {
  PackageName,
  packageLabel,
  parseRegistryListingSegments,
  wireRevision,
  wireRevisionHeader,
} from "@executor-js/sdk/core";
import { Data, Effect, Layer, Option, Schema } from "effect";
import { Atom } from "effect/reactivity";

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
});
export type ExploreListing = typeof ExploreListing.Type;

export class ExploreReadError extends Data.TaggedError("ExploreReadError")<{
  readonly reason: "not-found" | "unavailable";
}> {}

const runtime = Atom.runtime(Layer.empty);
const apiOrigin = () => import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN.replace(/\/+$/u, "");

const fetchExplore = (name?: PackageName) =>
  Effect.gen(function* () {
    const query = name === undefined ? "" : `?name=${encodeURIComponent(name)}`;
    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${apiOrigin()}/api/registry/explore${query}`, {
          headers: { [wireRevisionHeader]: String(wireRevision) },
        }),
      catch: () => new ExploreReadError({ reason: "unavailable" }),
    });
    if (!response.ok) return yield* new ExploreReadError({ reason: "unavailable" });
    const json = yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: () => new ExploreReadError({ reason: "unavailable" }),
    });
    return yield* Schema.decodeUnknownEffect(Schema.Array(ExploreListing))(json).pipe(
      Effect.mapError(() => new ExploreReadError({ reason: "unavailable" })),
    );
  });

const fetchReadme = (url: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: () => fetch(url),
      catch: () => new ExploreReadError({ reason: "unavailable" }),
    });
    if (response.status === 400 || response.status === 404)
      return yield* new ExploreReadError({ reason: "not-found" });
    if (!response.ok) return yield* new ExploreReadError({ reason: "unavailable" });
    return yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => new ExploreReadError({ reason: "unavailable" }),
    });
  });

export const publicApps = runtime
  .atom(Effect.suspend(() => fetchExplore()))
  .pipe(Atom.refreshOnWindowFocus);

export const publicApp = Atom.family((name: PackageName) =>
  runtime.atom(Effect.suspend(() => fetchExplore(name))).pipe(Atom.refreshOnWindowFocus),
);

const readmes = Atom.family((url: string) => runtime.atom(Effect.suspend(() => fetchReadme(url))));

export const publicAppReadme = (url: string) => readmes(url);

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

const isOfficialListing = (listing: ExploreListing) => listing.handle === "executor.sh";

const isFeaturedListing = (listing: ExploreListing) => {
  if (listing.title !== undefined && listing.title.trim() !== "") return true;
  return listing.description.trim() !== "" && packageLabel(listing.name) !== "executor";
};

const listingRank = (listing: ExploreListing) =>
  isOfficialListing(listing)
    ? 0
    : listing.title !== undefined && listing.title.trim() !== ""
      ? 1
      : isFeaturedListing(listing)
        ? 2
        : 3;

export function rankExplorePublications(
  listings: ReadonlyArray<ExploreListing>,
  query: string,
): {
  readonly featured: ReadonlyArray<ExploreListing>;
  readonly rest: ReadonlyArray<ExploreListing>;
} {
  const needle = query.trim().toLowerCase();
  const filtered =
    needle === ""
      ? listings
      : listings.filter((item) =>
          `${formatPublicationTitle(item)} ${item.name} ${item.description}`
            .toLowerCase()
            .includes(needle),
        );
  const sorted = filtered.toSorted((left, right) => {
    const rankDiff = listingRank(left) - listingRank(right);
    if (rankDiff !== 0) return rankDiff;
    return right.publishedAt.localeCompare(left.publishedAt);
  });
  if (needle !== "") return { featured: sorted, rest: [] };
  return {
    featured: sorted.filter((item) => listingRank(item) < 3),
    rest: sorted.filter((item) => listingRank(item) >= 3),
  };
}

export function publicAppsLocation(
  pathname: string,
):
  | { readonly kind: "directory" }
  | { readonly kind: "app"; readonly name: PackageName }
  | { readonly kind: "invalid" } {
  if (
    pathname === "/explore" ||
    pathname === "/explore/" ||
    pathname === "/apps" ||
    pathname === "/apps/"
  )
    return { kind: "directory" };
  if (pathname === "/explore/detail/index.html" || pathname === "/apps/detail/index.html")
    return { kind: "invalid" };
  const match = /^\/(?:explore|apps)\/([^/]+)\/([^/]+)\/?$/.exec(pathname);
  const rawScope = match?.[1];
  const rawApp = match?.[2];
  if (rawScope === undefined || rawApp === undefined) return { kind: "invalid" };
  const name = parseRegistryListingSegments(rawScope, rawApp);
  return Option.isSome(name) ? { kind: "app", name: name.value } : { kind: "invalid" };
}
