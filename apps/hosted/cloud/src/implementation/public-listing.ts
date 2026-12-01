import { Effect, Option, Schema } from "effect";
import {
  PackageName,
  Publication,
  PublicationIcon,
  RegistryError,
  packageLabel,
  packageScope,
  publishingDomain,
  registryPublicationPath,
  wireRevision,
  wireRevisionHeader,
} from "@executor-js/sdk/core";

export interface ServiceBinding {
  readonly fetch: (request: Request) => Promise<Response>;
}

export interface RegistryReader {
  readonly api: ServiceBinding;
  readonly origin: string;
}

export class ListingUnavailable extends Schema.TaggedError<ListingUnavailable>()(
  "ListingUnavailable",
  { status: Schema.optional(Schema.Int) },
) {}

const listingPage = /^\/apps\/([^/]+)\/([^/]+)\/?$/u;
const listingCard = /^\/apps\/([^/]+)\/([^/]+)\/og\.png$/u;

const packageNameOf = (scope: string, label: string) =>
  Option.liftThrowable(decodeURIComponent)(`@${scope}/${label}`).pipe(
    Option.filter(Schema.is(PackageName)),
  );

export const listingRoute = (pathname: string) => {
  const card = listingCard.exec(pathname);
  const page = card === null ? listingPage.exec(pathname) : null;
  const match = card ?? page;
  if (match === null) return Option.none();
  return Option.map(packageNameOf(match[1] ?? "", match[2] ?? ""), (name) => ({
    name,
    card: card !== null,
  }));
};

export const listingCardPath = (publication: Publication) =>
  `${registryPublicationPath(publication.name)}/og.png?v=${encodeURIComponent(publication.commit)}`;

export const listingDisplay = (publication: Publication) => {
  const scope = packageScope(publication.name);
  const community = scope.endsWith(`.${publishingDomain}`);
  return {
    title: publication.title ?? packageLabel(publication.name),
    publisher: community ? scope.slice(0, -(publishingDomain.length + 1)) : scope,
    community,
  };
};

const get = (reader: RegistryReader, path: string) =>
  Effect.tryPromise({
    try: () =>
      reader.api.fetch(
        new Request(new URL(path, reader.origin), {
          headers: { [wireRevisionHeader]: String(wireRevision) },
        }),
      ),
    catch: () => new ListingUnavailable({}),
  });

const json = (response: Response) =>
  Effect.tryPromise({
    try: (): Promise<unknown> => response.json(),
    catch: () => new ListingUnavailable({ status: response.status }),
  });

const isNotFound = (response: Response) =>
  response.status === 400
    ? json(response).pipe(
        Effect.map((body) =>
          Option.exists(
            Schema.decodeUnknownOption(Schema.toCodecJson(RegistryError))(body),
            (error) => error.reason === "not-found",
          ),
        ),
      )
    : Effect.succeed(false);

export const readListing = (reader: RegistryReader, name: PackageName) =>
  Effect.gen(function* () {
    const response = yield* get(reader, `/api/registry/apps?name=${encodeURIComponent(name)}`);
    if (response.status !== 200) return yield* new ListingUnavailable({ status: response.status });
    const listings = yield* json(response).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Publication))),
      Effect.mapError(() => new ListingUnavailable({ status: response.status })),
    );
    return Option.fromNullishOr(listings.find((listing) => listing.name === name));
  }).pipe(Effect.withSpan("site.listing.read"));

export const readListingIcon = (reader: RegistryReader, publication: Publication) =>
  Effect.gen(function* () {
    const response = yield* get(
      reader,
      `/api/registry/icon?name=${encodeURIComponent(publication.name)}&commit=${encodeURIComponent(publication.commit)}`,
    );
    if (response.status === 200)
      return Option.some(
        (yield* json(response).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(PublicationIcon)),
          Effect.mapError(() => new ListingUnavailable({ status: response.status })),
        )).src,
      );
    if (yield* isNotFound(response)) return Option.none<string>();
    return yield* new ListingUnavailable({ status: response.status });
  }).pipe(Effect.withSpan("site.listing.icon"));

export const listingPageMeta = (publication: Publication, page: URL) => {
  const { title, publisher } = listingDisplay(publication);
  const heading = `${title} by ${publisher} — Executor`;
  return {
    heading,
    description: publication.description === "" ? `${title} on Executor.` : publication.description,
    canonical: new URL(registryPublicationPath(publication.name), page.origin).href,
    image: new URL(listingCardPath(publication), page.origin).href,
  };
};
