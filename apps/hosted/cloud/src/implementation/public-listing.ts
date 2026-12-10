import { Effect, Option, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import {
  PackageName,
  Publication,
  PublicationIcon,
  RegistryError,
  packageLabel,
  packageScope,
  parseRegistryListingSegments,
  publishingDomain,
  registryListingLookupNames,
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
const detailAssetPath = "/apps/detail/index.html";

export const isListingPagePath = (pathname: string) =>
  pathname !== detailAssetPath && listingPage.test(pathname);

export const listingRoute = (pathname: string) => {
  if (pathname === detailAssetPath) return Option.none();
  const card = listingCard.exec(pathname);
  const page = card === null ? listingPage.exec(pathname) : null;
  const match = card ?? page;
  if (match === null) return Option.none();
  return Option.map(parseRegistryListingSegments(match[1] ?? "", match[2] ?? ""), (name) => ({
    name,
    card: card !== null,
  }));
};

export const listingLookupNames = registryListingLookupNames;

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
    for (const candidate of listingLookupNames(name)) {
      const response = yield* get(
        reader,
        `/api/registry/apps?name=${encodeURIComponent(candidate)}`,
      );
      if (response.status !== 200)
        return yield* new ListingUnavailable({ status: response.status });
      const listings = yield* json(response).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Publication))),
        Effect.mapError(() => new ListingUnavailable({ status: response.status })),
      );
      const found = listings.find((listing) => listing.name === candidate);
      if (found !== undefined) return Option.some(found);
    }
    return Option.none<Publication>();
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

export const listingCanonicalRedirect = (publication: Publication, page: URL) => {
  const canonicalPath = registryPublicationPath(publication.name);
  return page.pathname === canonicalPath
    ? Option.none<string>()
    : Option.some(new URL(`${canonicalPath}${page.search}`, page.origin).href);
};

export const listingFallbackUrl = (page: URL) => new URL(page.pathname, page.origin).href;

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

export interface WarmCardTracker {
  readonly claim: (key: string, now?: number) => Option.Option<number>;
  readonly release: (key: string, token: number) => void;
}

export const makeWarmCardTracker = (
  options: {
    readonly maxEntries?: number;
    readonly ttlMs?: number;
  } = {},
): WarmCardTracker => {
  const maxEntries = options.maxEntries ?? 500;
  const ttlMs = options.ttlMs ?? 5 * 60_000;
  const entries = new Map<string, { readonly expiresAt: number; readonly token: number }>();
  let nextToken = 1;
  return {
    claim: (key, now = Date.now()) => {
      const existing = entries.get(key);
      if (existing !== undefined && existing.expiresAt > now) return Option.none();
      entries.delete(key);
      if (entries.size >= maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      const token = nextToken++;
      entries.set(key, { expiresAt: now + ttlMs, token });
      return Option.some(token);
    },
    release: (key, token) => {
      const existing = entries.get(key);
      if (existing?.token === token) entries.delete(key);
    },
  };
};

export interface WarmCardTask {
  readonly key: string;
  readonly token: number;
  readonly url: string;
}

export const listingRedirectResponse = (location: string) =>
  HttpServerResponse.empty({
    status: 308,
    headers: {
      location,
      "cache-control": "public, max-age=300",
    },
  });

export type ListingPagePlan =
  | { readonly kind: "redirect"; readonly location: string; readonly warm?: WarmCardTask }
  | {
      readonly kind: "rewrite-meta";
      readonly meta: ReturnType<typeof listingPageMeta>;
      readonly warm?: WarmCardTask;
    }
  | { readonly kind: "rewrite-url"; readonly canonical: string };

export const planListingPage = (
  reader: RegistryReader,
  input: { readonly method: string; readonly url: URL; readonly name: PackageName },
  warmTracker: WarmCardTracker,
  now?: number,
) =>
  readListing(reader, input.name).pipe(
    Effect.catchTag("ListingUnavailable", (error) =>
      Effect.logWarning("Listing page served without its listing's head", {
        status: error.status,
      }).pipe(Effect.as(Option.none<Publication>())),
    ),
    Effect.map((found): ListingPagePlan => {
      if (Option.isNone(found))
        return { kind: "rewrite-url", canonical: listingFallbackUrl(input.url) };
      const publication = found.value;
      const warmKey = `${publication.name}@${publication.commit}`;
      const token = input.method === "GET" ? warmTracker.claim(warmKey, now) : Option.none();
      const warm = Option.isSome(token)
        ? {
            key: warmKey,
            token: token.value,
            url: new URL(listingCardPath(publication), input.url.origin).href,
          }
        : undefined;
      const redirect = listingCanonicalRedirect(publication, input.url);
      if (Option.isSome(redirect))
        return {
          kind: "redirect",
          location: redirect.value,
          ...(warm === undefined ? {} : { warm }),
        };
      return {
        kind: "rewrite-meta",
        meta: listingPageMeta(publication, input.url),
        ...(warm === undefined ? {} : { warm }),
      };
    }),
  );
