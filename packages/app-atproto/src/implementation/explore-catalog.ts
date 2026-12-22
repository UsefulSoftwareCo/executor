import { Clock, Effect, Option, Schema } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { PackageName, publishingDomain, registryListingLookupNames } from "@executor-js/sdk/core";
import { ExploreListing } from "../contracts/registry.ts";
import { utf8 } from "./bytes.ts";
import { cidFor } from "./cid.ts";
import { canParseUrl } from "@executor-js/utils/url";

export const catalogHandle = `executor.${publishingDomain}`;
export const catalogReadmePath = "/api/registry/catalog-readme";

const keptForMillis = 5 * 60_000;
const retryAfterMillis = 30_000;

export class ExploreCatalogUnavailable extends Schema.TaggedError<ExploreCatalogUnavailable>()(
  "ExploreCatalogUnavailable",
  {},
) {}

const CatalogIcon = Schema.Struct({
  src: Schema.NonEmptyString,
  mimeType: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.String),
});

const CatalogApp = Schema.Struct({
  id: Schema.NonEmptyString,
  package: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  icons: Schema.Array(CatalogIcon),
});

const CatalogIndex = Schema.Struct({
  version: Schema.Literal(1),
  apps: Schema.Array(Schema.Unknown),
});

const CatalogSource = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      content: Schema.String,
      encoding: Schema.optional(Schema.String),
    }),
  ),
});

const decodeApp = Schema.decodeUnknownOption(CatalogApp);
const decodeListing = Schema.decodeUnknownOption(ExploreListing);

export interface CatalogExploreListing {
  readonly listing: ExploreListing;
  readonly declared: string;
}

export interface ExploreCatalogService {
  readonly listings: Effect.Effect<ReadonlyArray<CatalogExploreListing>>;
  readonly readme: (
    entry: string,
  ) => Effect.Effect<Option.Option<string>, ExploreCatalogUnavailable>;
}

export interface CatalogListingOptions {
  readonly feedUrl: string;
  readonly apiOrigin: string;
  readonly publishedAt: string;
}

const iconOf = (icons: ReadonlyArray<typeof CatalogIcon.Type>, base: string) =>
  [
    ...icons.filter((icon) => icon.theme !== "dark"),
    ...icons.filter((icon) => icon.theme === "dark"),
  ].flatMap((icon) => {
    if (!canParseUrl(icon.src, base)) return [];
    const url = new URL(icon.src, base);
    return url.protocol === "https:" || url.protocol === "http:"
      ? [{ url: url.href, mimeType: icon.mimeType ?? "application/octet-stream" }]
      : [];
  })[0];

export const catalogExploreListings = (
  apps: ReadonlyArray<unknown>,
  options: CatalogListingOptions,
) =>
  Effect.gen(function* () {
    const did = `did:web:${encodeURIComponent(new URL(options.feedUrl).host)}`;
    const readmeBase = options.apiOrigin.replace(/\/+$/u, "");
    const seen = new Set<string>();
    const listings: Array<CatalogExploreListing> = [];
    for (const raw of apps) {
      const app = decodeApp(raw);
      if (Option.isNone(app) || seen.has(app.value.id)) continue;
      const { id, name, description, icons } = app.value;
      const cid = yield* cidFor("raw", utf8(JSON.stringify(raw)));
      const icon = iconOf(icons, options.feedUrl);
      const listing = decodeListing({
        name: `@${catalogHandle}/${id}`,
        handle: catalogHandle,
        did,
        version: "0.0.0",
        cid: cid.toString(),
        integrity: cid.integrity(),
        title: name,
        description,
        publishedAt: options.publishedAt,
        ...(icon === undefined
          ? {}
          : { icon: { cid: cid.toString(), size: 0, mimeType: icon.mimeType, url: icon.url } }),
        readme: {
          cid: cid.toString(),
          size: 0,
          mimeType: "text/markdown",
          url: `${readmeBase}${catalogReadmePath}?${new URLSearchParams({ entry: id }).toString()}`,
        },
        catalog: {
          entry: id,
          source: new URL(`apps/${encodeURIComponent(id)}.json`, options.feedUrl).href,
        },
      });
      if (Option.isNone(listing)) continue;
      seen.add(id);
      listings.push({ listing: listing.value, declared: app.value.package });
    }
    return listings;
  });

export const withCatalogListings = (
  published: ReadonlyArray<ExploreListing>,
  catalog: ReadonlyArray<CatalogExploreListing>,
): ReadonlyArray<ExploreListing> => {
  const taken = new Set<string>(published.map((listing) => listing.name));
  return [
    ...published,
    ...catalog
      .filter((item) => !taken.has(item.listing.name) && !taken.has(item.declared))
      .map((item) => item.listing),
  ];
};

export const catalogListingNamed = (
  catalog: ReadonlyArray<CatalogExploreListing>,
  name: string,
): CatalogExploreListing | undefined => {
  const trimmed = name.trim().toLowerCase();
  const normalized = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  if (!Schema.is(PackageName)(normalized)) return undefined;
  const lookups = new Set<string>(registryListingLookupNames(normalized));
  return catalog.find((item) => lookups.has(item.listing.name) || lookups.has(item.declared));
};

const publishedAtOf = (lastModified: string | undefined, now: number) => {
  const parsed = lastModified === undefined ? Number.NaN : Date.parse(lastModified);
  return new Date(Number.isNaN(parsed) ? now : parsed).toISOString();
};

export const makeExploreCatalog = (options: {
  readonly client: HttpClient.HttpClient;
  readonly feedUrl: string;
  readonly apiOrigin: string;
}): ExploreCatalogService => {
  let kept:
    | { readonly until: number; readonly listings: ReadonlyArray<CatalogExploreListing> }
    | undefined;

  const readIndex = (now: number) =>
    Effect.gen(function* () {
      const response = yield* options.client.get(options.feedUrl);
      if (response.status !== 200) return yield* new ExploreCatalogUnavailable();
      const index = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CatalogIndex))(
        yield* response.text,
      );
      return yield* catalogExploreListings(index.apps, {
        feedUrl: options.feedUrl,
        apiOrigin: options.apiOrigin,
        publishedAt: publishedAtOf(response.headers["last-modified"], now),
      });
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.timeout("5 seconds"),
      Effect.mapError(() => new ExploreCatalogUnavailable()),
    );

  const listings = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const current = kept;
    if (current !== undefined && current.until > now) return current.listings;
    return yield* readIndex(now).pipe(
      Effect.tap((fresh) =>
        Effect.sync(() => {
          kept = { until: now + keptForMillis, listings: fresh };
        }),
      ),
      Effect.catchTag("ExploreCatalogUnavailable", () =>
        Effect.logWarning(
          "Explore lists no catalog templates: the catalog feed is unavailable",
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              const stale = current?.listings ?? [];
              kept = { until: now + retryAfterMillis, listings: stale };
              return stale;
            }),
          ),
        ),
      ),
    );
  }).pipe(Effect.withSpan("registry.explore.catalog"));

  const readme = (entry: string) =>
    Effect.gen(function* () {
      const template = (yield* listings).find((item) => item.listing.catalog?.entry === entry);
      const source = template?.listing.catalog?.source;
      if (source === undefined) return Option.none<string>();
      const response = yield* options.client.get(source).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeout("10 seconds"),
        Effect.mapError(() => new ExploreCatalogUnavailable()),
      );
      if (response.status !== 200) return yield* new ExploreCatalogUnavailable();
      const files = yield* response.text.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(CatalogSource))),
        Effect.map(({ files }) => files),
        Effect.mapError(() => new ExploreCatalogUnavailable()),
      );
      const found = files.find(
        (file) => file.path.toLowerCase() === "readme.md" && file.encoding !== "base64",
      );
      return Option.some(found?.content ?? "");
    }).pipe(Effect.withSpan("registry.explore.catalog_readme"));

  return { listings, readme };
};
