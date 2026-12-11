import { Effect, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpServerResponse } from "effect/http";
import { ExploreListing } from "@executor-js/app-atproto/contracts";
import {
  explorePageSize,
  formatPublicationTitle,
  publisherCountLabel,
  publisherDisplay,
  publisherRouteSegment,
  rankPublisherListings,
} from "@executor-js/marketing/explore-listing";
import {
  PackageName,
  type PublisherHandle,
  packageLabel,
  packageScope,
  parseRegistryListingSegments,
  publishingDomain,
  registryListingLookupNames,
  registryPublicationPath,
  registryPublisherPath,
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

const profilePage = /^\/(?:explore|apps)\/([^/]+)\/?$/u;
const profileCard = /^\/(?:explore|apps)\/([^/]+)\/og\.png$/u;
const listingPage = /^\/(?:explore|apps)\/([^/]+)\/([^/]+)\/?$/u;
const listingCard = /^\/(?:explore|apps)\/([^/]+)\/([^/]+)\/og\.png$/u;
const detailAssetPath = "/explore/detail/index.html";
export const profileDocumentPath = "/explore/profile";

export const isListingPagePath = (pathname: string) =>
  pathname !== detailAssetPath && listingPage.test(pathname);

export const listingLegacyRedirect = (page: URL) => {
  if (page.pathname === "/apps" || page.pathname === "/apps/")
    return Option.some(new URL(`/explore${page.search}`, page.origin).href);
  if (page.pathname.startsWith("/apps/"))
    return Option.some(
      new URL(`/explore${page.pathname.slice("/apps".length)}${page.search}`, page.origin).href,
    );
  return Option.none<string>();
};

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

export const profileRoute = (pathname: string) => {
  const card = profileCard.exec(pathname);
  const segment = (card ?? profilePage.exec(pathname))?.[1];
  if (segment === undefined) return Option.none();
  return Option.map(publisherRouteSegment(segment), (handle) => ({
    handle,
    card: card !== null,
  }));
};

export const listingCardPath = (listing: ExploreListing) =>
  `${registryPublicationPath(listing.name)}/og.png?v=${encodeURIComponent(listing.cid)}`;

export const listingDisplay = (listing: ExploreListing) => {
  const scope = packageScope(listing.name);
  const community = scope.endsWith(`.${publishingDomain}`);
  return {
    title: listing.title ?? packageLabel(listing.name),
    publisher: scope,
    community,
  };
};

const get = (reader: RegistryReader, path: string) =>
  Effect.tryPromise({
    try: () => reader.api.fetch(new Request(new URL(path, reader.origin))),
    catch: () => new ListingUnavailable({}),
  });

const json = (response: Response) =>
  Effect.tryPromise({
    try: (): Promise<unknown> => response.json(),
    catch: () => new ListingUnavailable({ status: response.status }),
  });

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

export const readListing = (reader: RegistryReader, name: PackageName) =>
  Effect.gen(function* () {
    for (const candidate of listingLookupNames(name)) {
      const response = yield* get(
        reader,
        `/api/registry/explore?name=${encodeURIComponent(candidate)}`,
      );
      if (response.status !== 200)
        return yield* new ListingUnavailable({ status: response.status });
      const listings = yield* json(response).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ExploreListing))),
        Effect.mapError(() => new ListingUnavailable({ status: response.status })),
      );
      const found = listings.find((listing) => listing.name === candidate) ?? listings[0];
      if (found !== undefined) return Option.some(found);
    }
    return Option.none<ExploreListing>();
  }).pipe(Effect.withSpan("site.listing.read"));

const catalogIconUrl = (listing: ExploreListing) => {
  const icon = listing.icon?.url;
  const source = listing.catalog?.source;
  if (icon === undefined || source === undefined) return undefined;
  if (!URL.canParse(icon) || !URL.canParse(source)) return undefined;
  const url = new URL(icon);
  return url.protocol === "https:" && url.origin === new URL(source).origin ? url.href : undefined;
};

const readCatalogIcon = (url: string, mimeType: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    if (response.status !== 200) return Option.none<string>();
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    return Option.some(`data:${mimeType};base64,${bytesToBase64(bytes)}`);
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.timeout("10 seconds"),
    Effect.catch(() =>
      Effect.logWarning("App card draws its initial: the catalog icon could not be read").pipe(
        Effect.as(Option.none<string>()),
      ),
    ),
  );

export const readListingIcon = (reader: RegistryReader, listing: ExploreListing) =>
  Effect.gen(function* () {
    if (listing.icon === undefined) return Option.none<string>();
    if (listing.catalog !== undefined) {
      const url = catalogIconUrl(listing);
      return url === undefined
        ? Option.none<string>()
        : yield* readCatalogIcon(url, listing.icon.mimeType);
    }
    const response = yield* get(
      reader,
      `/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did: listing.did, cid: listing.icon.cid }).toString()}`,
    );
    if (response.status === 200) {
      const bytes = yield* Effect.tryPromise({
        try: async () => new Uint8Array(await response.arrayBuffer()),
        catch: () => new ListingUnavailable({ status: response.status }),
      });
      return Option.some(`data:${listing.icon.mimeType};base64,${bytesToBase64(bytes)}`);
    }
    if (response.status === 400 || response.status === 404) return Option.none<string>();
    return yield* new ListingUnavailable({ status: response.status });
  }).pipe(Effect.withSpan("site.listing.icon"));

export const readPublisher = (reader: RegistryReader, handle: PublisherHandle) =>
  Effect.gen(function* () {
    const response = yield* get(
      reader,
      `/api/registry/explore?${new URLSearchParams({ handle }).toString()}`,
    );
    if (response.status !== 200) return yield* new ListingUnavailable({ status: response.status });
    const listings = yield* json(response).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ExploreListing))),
      Effect.mapError(() => new ListingUnavailable({ status: response.status })),
    );
    return listings.filter((listing) => packageScope(listing.name) === handle);
  }).pipe(Effect.withSpan("site.publisher.read"));

export const publisherRevision = (listings: ReadonlyArray<ExploreListing>) => {
  let hash = 0x811c9dc5;
  for (const entry of listings.map((listing) => `${listing.name}@${listing.cid}`).toSorted()) {
    for (let index = 0; index < entry.length; index++) {
      hash ^= entry.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x0a;
    hash = Math.imul(hash, 0x01000193);
  }
  return `${listings.length}-${(hash >>> 0).toString(36)}`;
};

export const publisherCardPath = (handle: string, listings: ReadonlyArray<ExploreListing>) =>
  `${registryPublisherPath(handle)}/og.png?v=${publisherRevision(listings)}`;

export const publisherCard = (handle: PublisherHandle, listings: ReadonlyArray<ExploreListing>) => {
  const display = publisherDisplay(handle);
  return {
    handle: display.name,
    kind: display.kind,
    count: publisherCountLabel(handle, listings.length),
    apps: rankPublisherListings(listings, handle, "")
      .slice(0, 4)
      .map((listing) => ({ listing, title: formatPublicationTitle(listing) })),
  };
};

export interface PageMeta {
  readonly heading: string;
  readonly description: string;
  readonly canonical: string;
  readonly image?: string;
}

export const publisherPageMeta = (
  handle: PublisherHandle,
  listings: ReadonlyArray<ExploreListing>,
  page: URL,
): PageMeta => {
  const { name } = publisherDisplay(handle);
  const canonical = new URL(registryPublisherPath(handle), page.origin).href;
  if (listings.length === 0)
    return {
      heading: `@${name} — Executor Explore`,
      description: `No apps are published under @${name} on Executor.`,
      canonical,
    };
  const titles = rankPublisherListings(listings, handle, "")
    .slice(0, 3)
    .map(formatPublicationTitle);
  const more = listings.length - titles.length;
  return {
    heading: `@${name} — Executor Explore`,
    description: `${publisherCountLabel(handle, listings.length)} by @${name} on Executor: ${titles.join(", ")}${more > 0 ? ` and ${more.toLocaleString("en-US")} more` : ""}.`,
    canonical,
    image: new URL(publisherCardPath(handle, listings), page.origin).href,
  };
};

export const publisherBootstrap = (
  handle: PublisherHandle,
  listings: ReadonlyArray<ExploreListing>,
) => ({
  handle,
  count: listings.length,
  listings: rankPublisherListings(listings, handle, "").slice(0, explorePageSize),
});

export type PublisherBootstrap = ReturnType<typeof publisherBootstrap>;

export type ProfilePagePlan =
  | { readonly kind: "redirect"; readonly location: string }
  | {
      readonly kind: "profile";
      readonly status: 200 | 404;
      readonly meta: PageMeta;
      readonly bootstrap: PublisherBootstrap;
    }
  | { readonly kind: "rewrite-url"; readonly canonical: string };

export const planProfilePage = (
  reader: RegistryReader,
  input: { readonly url: URL; readonly handle: PublisherHandle },
) =>
  Effect.gen(function* () {
    const canonicalPath = registryPublisherPath(input.handle);
    if (input.url.pathname !== canonicalPath)
      return {
        kind: "redirect",
        location: new URL(`${canonicalPath}${input.url.search}`, input.url.origin).href,
      } as const;
    const found = yield* readPublisher(reader, input.handle).pipe(
      Effect.map(Option.some),
      Effect.catchTag("ListingUnavailable", (error) =>
        Effect.logWarning("Publisher page served without its publisher's head", {
          status: error.status,
        }).pipe(Effect.as(Option.none<ReadonlyArray<ExploreListing>>())),
      ),
    );
    if (Option.isNone(found))
      return { kind: "rewrite-url", canonical: listingFallbackUrl(input.url) } as const;
    const listings = found.value;
    return {
      kind: "profile",
      status: listings.length === 0 ? 404 : 200,
      meta: publisherPageMeta(input.handle, listings, input.url),
      bootstrap: publisherBootstrap(input.handle, listings),
    } as const;
  }).pipe(Effect.map((plan): ProfilePagePlan => plan));

export const listingCanonicalRedirect = (listing: ExploreListing, page: URL) => {
  const canonicalPath = registryPublicationPath(listing.name);
  return page.pathname === canonicalPath
    ? Option.none<string>()
    : Option.some(new URL(`${canonicalPath}${page.search}`, page.origin).href);
};

export const listingFallbackUrl = (page: URL) => new URL(page.pathname, page.origin).href;

export const listingPageMeta = (listing: ExploreListing, page: URL): Required<PageMeta> => {
  const { title, publisher } = listingDisplay(listing);
  const heading = `${title} by ${publisher} — Executor`;
  return {
    heading,
    description: listing.description === "" ? `${title} on Executor.` : listing.description,
    canonical: new URL(registryPublicationPath(listing.name), page.origin).href,
    image: new URL(listingCardPath(listing), page.origin).href,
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

export const serializeBootstrap = (value: ExploreListing | PublisherBootstrap) =>
  JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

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
      readonly listing: ExploreListing;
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
      }).pipe(Effect.as(Option.none<ExploreListing>())),
    ),
    Effect.map((found): ListingPagePlan => {
      if (Option.isNone(found)) {
        const legacy = listingLegacyRedirect(input.url);
        if (Option.isSome(legacy)) return { kind: "redirect", location: legacy.value };
        return { kind: "rewrite-url", canonical: listingFallbackUrl(input.url) };
      }
      const listing = found.value;
      const warmKey = `${listing.name}@${listing.cid}`;
      const token = input.method === "GET" ? warmTracker.claim(warmKey, now) : Option.none();
      const warm = Option.isSome(token)
        ? {
            key: warmKey,
            token: token.value,
            url: new URL(listingCardPath(listing), input.url.origin).href,
          }
        : undefined;
      const redirect = listingCanonicalRedirect(listing, input.url);
      if (Option.isSome(redirect))
        return {
          kind: "redirect",
          location: redirect.value,
          ...(warm === undefined ? {} : { warm }),
        };
      return {
        kind: "rewrite-meta",
        meta: listingPageMeta(listing, input.url),
        listing,
        ...(warm === undefined ? {} : { warm }),
      };
    }),
  );

const isHtmlResponse = (response: HttpServerResponse.HttpServerResponse) =>
  (response.headers["content-type"] ?? "").toLowerCase().includes("text/html");

export type MarketingListingOutcome =
  | { readonly kind: "response"; readonly response: HttpServerResponse.HttpServerResponse }
  | { readonly kind: "api" }
  | { readonly kind: "unmatched" };

export const dispatchMarketingListing = <RC, RO, RF, RW>(
  deps: {
    readonly api: ServiceBinding;
    readonly cards: () => Effect.Effect<ServiceBinding, never, RC>;
    readonly origin: () => Effect.Effect<string, never, RO>;
    readonly fetchDocument: () => Effect.Effect<HttpServerResponse.HttpServerResponse, never, RF>;
    readonly fetchProfileDocument: () => Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      never,
      RF
    >;
    readonly rewriteMeta: (
      response: Response,
      meta: ReturnType<typeof listingPageMeta>,
      listing: ExploreListing,
    ) => Response;
    readonly rewriteProfile: (
      response: Response,
      meta: PageMeta,
      bootstrap: PublisherBootstrap,
    ) => Response;
    readonly rewriteUrl: (response: Response, canonical: string) => Response;
    readonly waitUntil: (effect: Effect.Effect<void>) => Effect.Effect<void, never, RW>;
    readonly warmTracker: WarmCardTracker;
  },
  input: {
    readonly method: string;
    readonly url: URL;
    readonly toWebRequest: () => Effect.Effect<Request>;
  },
): Effect.Effect<MarketingListingOutcome, never, RC | RO | RF | RW> =>
  Effect.gen(function* () {
    const read = input.method === "GET" || input.method === "HEAD";
    if (!read) return { kind: "unmatched" } as const;
    const path = input.url.pathname;
    if (path === "/apps" || path === "/apps/")
      return {
        kind: "response",
        response: listingRedirectResponse(
          new URL(`/explore${input.url.search}`, input.url.origin).href,
        ),
      } as const;
    const profile = profileRoute(path);
    if (Option.isSome(profile) && profile.value.card) {
      const cards = yield* deps.cards();
      const web = yield* input.toWebRequest();
      return {
        kind: "response",
        response: HttpServerResponse.fromWeb(yield* Effect.promise(() => cards.fetch(web))),
      } as const;
    }
    if (Option.isSome(profile)) {
      const origin = yield* deps.origin();
      const plan = yield* planProfilePage(
        { api: deps.api, origin },
        { url: input.url, handle: profile.value.handle },
      );
      if (plan.kind === "redirect")
        return { kind: "response", response: listingRedirectResponse(plan.location) } as const;
      const page = yield* deps.fetchProfileDocument();
      if (page.status !== 200 || !isHtmlResponse(page))
        return { kind: "response", response: page } as const;
      const web = HttpServerResponse.toWeb(page);
      if (plan.kind === "rewrite-url")
        return {
          kind: "response",
          response: HttpServerResponse.fromWeb(deps.rewriteUrl(web, plan.canonical)),
        } as const;
      const rewritten = deps.rewriteProfile(web, plan.meta, plan.bootstrap);
      return {
        kind: "response",
        response: HttpServerResponse.fromWeb(
          plan.status === 200
            ? rewritten
            : new Response(rewritten.body, { status: plan.status, headers: rewritten.headers }),
        ),
      } as const;
    }
    const listing = listingRoute(path);
    if (Option.isSome(listing) && listing.value.card) {
      const cards = yield* deps.cards();
      const web = yield* input.toWebRequest();
      return {
        kind: "response",
        response: HttpServerResponse.fromWeb(yield* Effect.promise(() => cards.fetch(web))),
      } as const;
    }
    if (Option.isSome(listing)) {
      const origin = yield* deps.origin();
      const plan = yield* planListingPage(
        { api: deps.api, origin },
        { method: input.method, url: input.url, name: listing.value.name },
        deps.warmTracker,
      );
      if ("warm" in plan && plan.warm !== undefined) {
        const warm = plan.warm;
        const cards = yield* deps.cards();
        yield* deps.waitUntil(
          Effect.tryPromise(() =>
            cards.fetch(new Request(warm.url, { method: "GET" })).then(async (response) => {
              await response.body?.cancel();
              if (!response.ok) deps.warmTracker.release(warm.key, warm.token);
            }),
          ).pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                deps.warmTracker.release(warm.key, warm.token);
              }),
            ),
          ),
        );
      }
      if (plan.kind === "redirect")
        return { kind: "response", response: listingRedirectResponse(plan.location) } as const;
      const page = yield* deps.fetchDocument();
      if (page.status !== 404) {
        if (page.status !== 200 || !isHtmlResponse(page))
          return { kind: "response", response: page } as const;
        return {
          kind: "response",
          response: HttpServerResponse.fromWeb(
            plan.kind === "rewrite-meta"
              ? deps.rewriteMeta(HttpServerResponse.toWeb(page), plan.meta, plan.listing)
              : deps.rewriteUrl(HttpServerResponse.toWeb(page), plan.canonical),
          ),
        } as const;
      }
      return { kind: "api" } as const;
    }
    if (isListingPagePath(path)) {
      const legacy = listingLegacyRedirect(input.url);
      if (Option.isSome(legacy))
        return { kind: "response", response: listingRedirectResponse(legacy.value) } as const;
      const page = yield* deps.fetchDocument();
      if (page.status !== 404) {
        if (page.status !== 200 || !isHtmlResponse(page))
          return { kind: "response", response: page } as const;
        return {
          kind: "response",
          response: HttpServerResponse.fromWeb(
            deps.rewriteUrl(HttpServerResponse.toWeb(page), listingFallbackUrl(input.url)),
          ),
        } as const;
      }
      return { kind: "api" } as const;
    }
    return { kind: "unmatched" } as const;
  });
