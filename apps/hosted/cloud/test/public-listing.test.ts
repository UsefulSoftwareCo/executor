import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import {
  PackageName,
  publishingDomain,
  registryPublicationPath,
  wireRevision,
  wireRevisionHeader,
  type Publication,
} from "@executor-js/sdk/core";
import { Effect, Option, Schema } from "effect";
import {
  isListingPagePath,
  listingCanonicalRedirect,
  listingCardPath,
  listingFallbackUrl,
  listingLookupNames,
  listingPageMeta,
  listingRedirectResponse,
  listingRoute,
  makeWarmCardTracker,
  planListingPage,
  readListing,
  type RegistryReader,
} from "../src/implementation/public-listing.ts";
import declarations from "./public-listing.verifies.ts";

const Slug = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{1,18}[a-z0-9]$/u));
const CustomDomain = Schema.Struct({
  label: Slug,
  tld: Schema.Literals(["com", "dev", "io", "org"]),
});
const PageVariant = Schema.Literals([
  "canonical",
  "trailing-slash",
  "short",
  "at-short",
  "encoded-at-short",
  "at-full",
  "uppercase-short",
  "uppercase-full",
]);
const CardVariant = Schema.Literals([
  "canonical",
  "short",
  "at-short",
  "encoded-at-short",
  "at-full",
  "uppercase-short",
  "uppercase-full",
]);
const Query = Schema.Literals(["", "?x=1", "?utm_source=x&v=2"]);

const commit = "cf5a7f7841efd4aa0c36d965943d3657087e5129";
const siteOrigin = "https://executor.sh";
const apiOrigin = "https://api.executor.sh";

const makePublication = (name: PackageName, title: string): Publication => ({
  name,
  commit,
  description: `Description for ${title}`,
  publishedAt: "2026-12-09T00:00:00.000Z",
  title,
});

const readerFor = (published: ReadonlyArray<Publication>, status = 200) => {
  const seenNames: Array<string> = [];
  const reader: RegistryReader = {
    origin: apiOrigin,
    api: {
      fetch: async (request) => {
        expect(request.headers.get(wireRevisionHeader)).toBe(String(wireRevision));
        const url = new URL(request.url);
        expect(url.pathname).toBe("/api/registry/apps");
        const requested = url.searchParams.get("name");
        if (requested !== null) seenNames.push(requested);
        if (status !== 200) return new Response("error", { status });
        const matches = published.filter((item) => item.name === requested);
        return new Response(JSON.stringify(matches), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    },
  };
  return { reader, seenNames };
};

const pagePathFor = (scope: string, label: string, variant: typeof PageVariant.Type) => {
  const full = `${scope}.${publishingDomain}`;
  switch (variant) {
    case "canonical":
      return `/apps/${full}/${label}`;
    case "trailing-slash":
      return `/apps/${full}/${label}/`;
    case "short":
      return `/apps/${scope}/${label}`;
    case "at-short":
      return `/apps/@${scope}/${label}`;
    case "encoded-at-short":
      return `/apps/%40${scope}/${label}`;
    case "at-full":
      return `/apps/@${full}/${label}`;
    case "uppercase-short":
      return `/apps/${scope.toUpperCase()}/${label.toUpperCase()}`;
    case "uppercase-full":
      return `/apps/${full.toUpperCase()}/${label.toUpperCase()}`;
  }
};

const cardPathFor = (scope: string, label: string, variant: typeof CardVariant.Type) => {
  const full = `${scope}.${publishingDomain}`;
  switch (variant) {
    case "canonical":
      return `/apps/${full}/${label}/og.png`;
    case "short":
      return `/apps/${scope}/${label}/og.png`;
    case "at-short":
      return `/apps/@${scope}/${label}/og.png`;
    case "encoded-at-short":
      return `/apps/%40${scope}/${label}/og.png`;
    case "at-full":
      return `/apps/@${full}/${label}/og.png`;
    case "uppercase-short":
      return `/apps/${scope.toUpperCase()}/${label.toUpperCase()}/og.png`;
    case "uppercase-full":
      return `/apps/${full.toUpperCase()}/${label.toUpperCase()}/og.png`;
  }
};

tests(declarations, {
  "routes-resolve-and-canonicalize": property(
    {
      org: Slug,
      label: Slug,
      domain: CustomDomain,
      pageVariant: PageVariant,
      cardVariant: CardVariant,
      query: Query,
    },
    ({ org, label, domain, pageVariant, cardVariant, query }) =>
      Effect.gen(function* () {
        const communityName = Schema.decodeUnknownSync(PackageName)(
          `@${org}.${publishingDomain}/${label}`,
        );
        const bareName = Schema.decodeUnknownSync(PackageName)(`@${org}/${label}`);
        const customScope = `${domain.label}.${domain.tld}`;
        const customName = Schema.decodeUnknownSync(PackageName)(`@${customScope}/${label}`);
        const communityPub = makePublication(communityName, "Community App");
        const barePub = makePublication(bareName, "Bare App");
        const customPub = makePublication(customName, "Custom App");

        const pagePath = pagePathFor(org, label, pageVariant);
        const parsedPage = listingRoute(pagePath);
        expect(Option.isSome(parsedPage)).toBe(true);
        if (Option.isNone(parsedPage)) return;
        expect(parsedPage.value.card).toBe(false);
        expect(isListingPagePath(pagePath)).toBe(true);

        const url = new URL(`${pagePath}${query}`, siteOrigin);
        const canonicalPath = registryPublicationPath(communityName);
        const expectedCardUrl = `${siteOrigin}${listingCardPath(communityPub)}`;
        const expectedMeta = listingPageMeta(communityPub, url);

        const headTracker = makeWarmCardTracker({ ttlMs: 1_000 });
        const { reader: headReader, seenNames: headSeen } = readerFor([communityPub, customPub]);
        const headPlan = yield* planListingPage(
          headReader,
          { method: "HEAD", url, name: parsedPage.value.name },
          headTracker,
          100,
        );
        expect(headSeen).toEqual([communityName]);
        if (pageVariant === "canonical") {
          expect(headPlan).toEqual({ kind: "rewrite-meta", meta: expectedMeta });
        } else {
          expect(headPlan).toEqual({
            kind: "redirect",
            location: `${siteOrigin}${canonicalPath}${query}`,
          });
        }

        const getTracker = makeWarmCardTracker({ ttlMs: 1_000 });
        const { reader: getReader } = readerFor([communityPub, customPub]);
        const firstGet = yield* planListingPage(
          getReader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          100,
        );
        const secondGet = yield* planListingPage(
          getReader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          500,
        );
        const expiredGet = yield* planListingPage(
          getReader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          1_100,
        );
        const firstWarm = { key: `${communityName}@${commit}`, token: 1, url: expectedCardUrl };
        const secondWarm = { key: `${communityName}@${commit}`, token: 2, url: expectedCardUrl };
        if (pageVariant === "canonical") {
          expect(firstGet).toEqual({ kind: "rewrite-meta", meta: expectedMeta, warm: firstWarm });
          expect(secondGet).toEqual({ kind: "rewrite-meta", meta: expectedMeta });
          expect(expiredGet).toEqual({
            kind: "rewrite-meta",
            meta: expectedMeta,
            warm: secondWarm,
          });
        } else {
          const location = `${siteOrigin}${canonicalPath}${query}`;
          expect(firstGet).toEqual({ kind: "redirect", location, warm: firstWarm });
          expect(secondGet).toEqual({ kind: "redirect", location });
          expect(expiredGet).toEqual({ kind: "redirect", location, warm: secondWarm });
          const redirectResponse = listingRedirectResponse(location);
          expect(redirectResponse.status).toBe(308);
          expect(redirectResponse.headers.location).toBe(location);
          expect(redirectResponse.headers["cache-control"]).toBe("public, max-age=300");
        }

        getTracker.release(firstWarm.key, firstWarm.token);
        const afterStaleRelease = yield* planListingPage(
          getReader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          1_125,
        );
        expect("warm" in afterStaleRelease ? afterStaleRelease.warm : undefined).toBeUndefined();

        getTracker.release(secondWarm.key, secondWarm.token);
        const afterMatchingRelease = yield* planListingPage(
          getReader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          1_150,
        );
        expect("warm" in afterMatchingRelease ? afterMatchingRelease.warm : undefined).toEqual({
          key: `${communityName}@${commit}`,
          token: 3,
          url: expectedCardUrl,
        });

        const missingReader = readerFor([]);
        expect(
          yield* planListingPage(
            missingReader.reader,
            { method: "GET", url, name: parsedPage.value.name },
            getTracker,
            1_200,
          ),
        ).toEqual({ kind: "rewrite-url", canonical: `${siteOrigin}${pagePath}` });

        const unavailableReader = readerFor([], 503);
        expect(
          yield* planListingPage(
            unavailableReader.reader,
            { method: "GET", url, name: parsedPage.value.name },
            getTracker,
            1_200,
          ),
        ).toEqual({ kind: "rewrite-url", canonical: listingFallbackUrl(url) });

        const cardPath = cardPathFor(org, label, cardVariant);
        const parsedCard = listingRoute(cardPath);
        expect(Option.isSome(parsedCard)).toBe(true);
        if (Option.isNone(parsedCard)) return;
        expect(parsedCard.value.card).toBe(true);
        const cardReader = readerFor([communityPub]);
        expect(yield* readListing(cardReader.reader, parsedCard.value.name)).toEqual(
          Option.some(communityPub),
        );
        expect(cardReader.seenNames).toEqual([communityName]);

        const bareReader = readerFor([barePub]);
        expect(yield* readListing(bareReader.reader, bareName)).toEqual(Option.some(barePub));
        expect(bareReader.seenNames).toEqual([communityName, bareName]);

        const customPaths = [
          `/apps/${customScope}/${label}`,
          `/apps/@${customScope}/${label}`,
          `/apps/${customScope.toUpperCase()}/${label.toUpperCase()}`,
          `/apps/${customScope}/${label}/`,
        ] as const;
        for (const customPath of customPaths) {
          const customRoute = listingRoute(customPath);
          expect(Option.isSome(customRoute)).toBe(true);
          if (Option.isNone(customRoute)) continue;
          expect(listingLookupNames(customRoute.value.name)).toEqual([customName]);
          const customReader = readerFor([customPub]);
          expect(yield* readListing(customReader.reader, customRoute.value.name)).toEqual(
            Option.some(customPub),
          );
          const customUrl = new URL(`${customPath}${query}`, siteOrigin);
          const expectedRedirect =
            customPath === `/apps/${customScope}/${label}`
              ? Option.none()
              : Option.some(`${siteOrigin}/apps/${customScope}/${label}${query}`);
          expect(listingCanonicalRedirect(customPub, customUrl)).toEqual(expectedRedirect);
        }

        const invalidPaths = [
          `/apps/@@${org}/${label}`,
          `/apps/${org}%2Fother/${label}`,
          `/apps/${org}/${label}%2Fother`,
          `/apps/%E0%A4%A/${label}`,
          "/apps/detail",
          "/apps/detail/index.html",
          `/apps/${org}/${label}/extra`,
          `/apps/${org}/${label}/og.png/`,
        ];
        for (const invalid of invalidPaths) {
          expect(listingRoute(invalid)).toEqual(Option.none());
        }
        expect(isListingPagePath("/apps/detail/index.html")).toBe(false);
      }),
    { runs: 40 },
  ),
});
