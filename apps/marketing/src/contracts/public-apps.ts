import { PackageName, type PublisherHandle } from "@executor-js/sdk/core";
import { Data, Effect, Layer, Schema } from "effect";
import { Atom } from "effect/reactivity";
import { ExploreListing, publisherListings } from "./explore-listing.ts";

export * from "./explore-listing.ts";

export class ExploreReadError extends Data.TaggedError("ExploreReadError")<{
  readonly reason: "not-found" | "unavailable";
}> {}

const runtime = Atom.runtime(Layer.empty);
const apiOrigin = () => import.meta.env.PUBLIC_EXECUTOR_API_ORIGIN.replace(/\/+$/u, "");

const fetchExplore = (filter?: { readonly name: PackageName } | { readonly handle: string }) =>
  Effect.gen(function* () {
    const query =
      filter === undefined ? "" : `?${new URLSearchParams(Object.entries(filter)).toString()}`;
    const response = yield* Effect.tryPromise({
      try: () => fetch(`${apiOrigin()}/api/registry/explore${query}`),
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
  runtime.atom(Effect.suspend(() => fetchExplore({ name }))).pipe(Atom.refreshOnWindowFocus),
);

export const publicPublisher = Atom.family((handle: PublisherHandle) =>
  runtime
    .atom(
      Effect.suspend(() =>
        fetchExplore({ handle }).pipe(
          Effect.map((listings) => publisherListings(listings, handle)),
        ),
      ),
    )
    .pipe(Atom.refreshOnWindowFocus, Atom.keepAlive),
);

const readmes = Atom.family((url: string) => runtime.atom(Effect.suspend(() => fetchReadme(url))));

export const publicAppReadme = (url: string) => readmes(url);

export const publicAppSkillFile = (url: string) => readmes(url);
