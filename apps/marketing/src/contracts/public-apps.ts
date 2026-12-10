import {
  type PackageName,
  type Publication,
  type Registry,
  packageLabel,
  parseRegistryListingSegments,
  registryListingLookupNames,
  remoteRegistry,
} from "@executor-js/sdk/core";
import { Data, Effect, Layer, Option } from "effect";
import { Atom } from "effect/reactivity";

const runtime = Atom.runtime(Layer.empty);
const registry = () => remoteRegistry(import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN);
export const publicApps = runtime
  .atom(Effect.suspend(() => registry().list()))
  .pipe(Atom.refreshOnWindowFocus);
export const readPublicApp = (client: Pick<Registry, "list">, name: PackageName) =>
  Effect.gen(function* () {
    for (const candidate of registryListingLookupNames(name)) {
      const listings = yield* client.list(candidate);
      const found = listings.find((item) => item.name === candidate);
      if (found !== undefined) return [found] as ReadonlyArray<Publication>;
    }
    return [] as ReadonlyArray<Publication>;
  });
export const publicApp = Atom.family((name: PackageName) =>
  runtime
    .atom(Effect.suspend(() => readPublicApp(registry(), name)))
    .pipe(Atom.refreshOnWindowFocus),
);
class SnapshotReference extends Data.Class<{ readonly name: string; readonly commit: string }> {}
const snapshots = Atom.family((reference: SnapshotReference) =>
  runtime.atom(Effect.suspend(() => registry().snapshot(reference.name, reference.commit))),
);
const icons = Atom.family((reference: SnapshotReference) =>
  runtime.atom(
    Effect.suspend(() =>
      registry()
        .icon(reference.name, reference.commit)
        .pipe(
          Effect.map((icon) => icon.src as string | null),
          Effect.catch(() => Effect.succeed<string | null>(null)),
        ),
    ),
  ),
);
export const publicAppFiles = (name: string, commit: string) =>
  snapshots(new SnapshotReference({ name, commit }));
export const publicAppIcon = (name: string, commit: string) =>
  icons(new SnapshotReference({ name, commit }));

export function formatLabelTitle(label: string): string {
  return label
    .split("-")
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(" ");
}

export function formatPublicationTitle(publication: Publication): string {
  const trimmed = publication.title?.trim();
  return trimmed !== undefined && trimmed !== ""
    ? trimmed
    : formatLabelTitle(packageLabel(publication.name));
}

const isFeaturedPublication = (publication: Publication) => {
  if (publication.title !== undefined && publication.title.trim() !== "") return true;
  return publication.description.trim() !== "" && packageLabel(publication.name) !== "executor";
};

const publicationRank = (publication: Publication) =>
  publication.title !== undefined && publication.title.trim() !== ""
    ? 0
    : isFeaturedPublication(publication)
      ? 1
      : 2;

export function rankExplorePublications(
  publications: ReadonlyArray<Publication>,
  query: string,
): {
  readonly featured: ReadonlyArray<Publication>;
  readonly rest: ReadonlyArray<Publication>;
} {
  const needle = query.trim().toLowerCase();
  const filtered =
    needle === ""
      ? publications
      : publications.filter((item) =>
          `${formatPublicationTitle(item)} ${item.name} ${item.description}`
            .toLowerCase()
            .includes(needle),
        );
  const sorted = filtered.toSorted((left, right) => {
    const rankDiff = publicationRank(left) - publicationRank(right);
    if (rankDiff !== 0) return rankDiff;
    return right.publishedAt.localeCompare(left.publishedAt);
  });
  if (needle !== "") return { featured: sorted, rest: [] };
  return {
    featured: sorted.filter((item) => publicationRank(item) < 2),
    rest: sorted.filter((item) => publicationRank(item) >= 2),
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
