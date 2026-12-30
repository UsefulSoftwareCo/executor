import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Did, ExploreListing } from "@executor-js/app-atproto/contracts";
import {
  PackageName,
  packageScope,
  publishingDomain,
  registryPublicationPath,
} from "@executor-js/sdk/core";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse, HttpServerResponse } from "effect/http";
import {
  dispatchMarketingListing,
  planProfilePage,
  profileRoute,
  publisherBootstrap,
  publisherCard,
  publisherCardPath,
  publisherPageMeta,
  publisherRevision,
  readPublisher,
  type PageMeta,
  type PublisherBootstrap,
  isListingPagePath,
  listingCanonicalRedirect,
  listingCardPath,
  listingFallbackUrl,
  listingLegacyRedirect,
  listingLookupNames,
  listingPageMeta,
  listingRedirectResponse,
  listingRoute,
  makeWarmCardTracker,
  planListingPage,
  readListing,
  readListingIcon,
  serializeBootstrap,
  type RegistryReader,
} from "../src/implementation/public-listing.ts";
import declarations from "./public-listing.verifies.ts";
import { explorePageSize } from "@executor-js/marketing/explore-listing";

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
  "legacy-full",
  "legacy-short",
]);
const CardVariant = Schema.Literals([
  "canonical",
  "short",
  "at-short",
  "encoded-at-short",
  "at-full",
  "uppercase-short",
  "uppercase-full",
  "legacy-full",
  "legacy-short",
]);
const Query = Schema.Literals(["", "?x=1", "?utm_source=x&v=2"]);

const commit = "cf5a7f7841efd4aa0c36d965943d3657087e5129";
const sampleCid = "bafyreiep3mdkruhjttnwpjgg5bchu3ve2rgfnwu63rflio7ramwlioxg7a";
const sampleIntegrity = "sha256-lYazu5O+SijIEcUJTyRii4CXDRVfGqKMGbRhw5Gq6qY=";
const sampleDid = Schema.decodeUnknownSync(Did)(
  "did:web:api.executor.sh:publishers:zgs2ito5w3uqrtnt52nh5otl",
);
const siteOrigin = "https://executor.sh";
const apiOrigin = "https://api.executor.sh";

const makeListing = (name: PackageName, title: string): ExploreListing => {
  const scope = packageScope(name);
  const handle = scope.includes(".") ? scope : `${scope}.${publishingDomain}`;
  return {
    name,
    handle,
    did: sampleDid,
    version: "1.0.0",
    cid: sampleCid,
    integrity: sampleIntegrity,
    commit,
    description: `Description for ${title}`,
    publishedAt: "2026-12-09T00:00:00.000Z",
    title,
  };
};

const readerFor = (published: ReadonlyArray<ExploreListing>, status = 200) => {
  const seenNames: Array<string> = [];
  const reader: RegistryReader = {
    origin: apiOrigin,
    api: {
      fetch: async (request) => {
        const url = new URL(request.url);
        expect(url.pathname).toBe("/api/registry/explore");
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

const publisherReaderFor = (published: ReadonlyArray<ExploreListing>, status = 200) => {
  const seenHandles: Array<string> = [];
  const reader: RegistryReader = {
    origin: apiOrigin,
    api: {
      fetch: async (request) => {
        const url = new URL(request.url);
        expect(url.pathname).toBe("/api/registry/explore");
        expect(url.searchParams.has("name")).toBe(false);
        const handle = url.searchParams.get("handle") ?? "";
        seenHandles.push(handle);
        if (status !== 200) return new Response("error", { status });
        return new Response(
          JSON.stringify([
            ...published.filter((item) => packageScope(item.name) === handle),
            ...published.slice(0, 1),
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    },
  };
  return { reader, seenHandles };
};

const pagePathFor = (scope: string, label: string, variant: typeof PageVariant.Type) => {
  const full = `${scope}.${publishingDomain}`;
  switch (variant) {
    case "canonical":
      return `/explore/${full}/${label}`;
    case "trailing-slash":
      return `/explore/${full}/${label}/`;
    case "short":
      return `/explore/${scope}/${label}`;
    case "at-short":
      return `/explore/@${scope}/${label}`;
    case "encoded-at-short":
      return `/explore/%40${scope}/${label}`;
    case "at-full":
      return `/explore/@${full}/${label}`;
    case "uppercase-short":
      return `/explore/${scope.toUpperCase()}/${label.toUpperCase()}`;
    case "uppercase-full":
      return `/explore/${full.toUpperCase()}/${label.toUpperCase()}`;
    case "legacy-full":
      return `/apps/${full}/${label}`;
    case "legacy-short":
      return `/apps/${scope}/${label}`;
  }
};

const cardPathFor = (scope: string, label: string, variant: typeof CardVariant.Type) => {
  const full = `${scope}.${publishingDomain}`;
  switch (variant) {
    case "canonical":
      return `/explore/${full}/${label}/og.png`;
    case "short":
      return `/explore/${scope}/${label}/og.png`;
    case "at-short":
      return `/explore/@${scope}/${label}/og.png`;
    case "encoded-at-short":
      return `/explore/%40${scope}/${label}/og.png`;
    case "at-full":
      return `/explore/@${full}/${label}/og.png`;
    case "uppercase-short":
      return `/explore/${scope.toUpperCase()}/${label.toUpperCase()}/og.png`;
    case "uppercase-full":
      return `/explore/${full.toUpperCase()}/${label.toUpperCase()}/og.png`;
    case "legacy-full":
      return `/apps/${full}/${label}/og.png`;
    case "legacy-short":
      return `/apps/${scope}/${label}/og.png`;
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
        const communityPub = makeListing(communityName, "Community App");
        const barePub = makeListing(bareName, "Bare App");
        const customPub = makeListing(customName, "Custom App");

        const pagePath = pagePathFor(org, label, pageVariant);
        const parsedPage = listingRoute(pagePath);
        expect(Option.isSome(parsedPage)).toBe(true);
        if (Option.isNone(parsedPage)) return;
        expect(parsedPage.value.card).toBe(false);
        expect(isListingPagePath(pagePath)).toBe(true);

        const url = new URL(`${pagePath}${query}`, siteOrigin);
        const canonicalPath = registryPublicationPath(communityName);
        expect(canonicalPath).toBe(`/explore/${org}.${publishingDomain}/${label}`);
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
          expect(headPlan).toEqual({
            kind: "rewrite-meta",
            meta: expectedMeta,
            listing: communityPub,
          });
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
        const firstWarm = { key: `${communityName}@${sampleCid}`, token: 1, url: expectedCardUrl };
        const secondWarm = { key: `${communityName}@${sampleCid}`, token: 2, url: expectedCardUrl };
        if (pageVariant === "canonical") {
          expect(firstGet).toEqual({
            kind: "rewrite-meta",
            meta: expectedMeta,
            listing: communityPub,
            warm: firstWarm,
          });
          expect(secondGet).toEqual({
            kind: "rewrite-meta",
            meta: expectedMeta,
            listing: communityPub,
          });
          expect(expiredGet).toEqual({
            kind: "rewrite-meta",
            meta: expectedMeta,
            listing: communityPub,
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
          key: `${communityName}@${sampleCid}`,
          token: 3,
          url: expectedCardUrl,
        });

        const missingReader = readerFor([]);
        const missingPlan = yield* planListingPage(
          missingReader.reader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          1_200,
        );
        if (pagePath.startsWith("/apps/")) {
          expect(missingPlan).toEqual({
            kind: "redirect",
            location: `${siteOrigin}/explore${pagePath.slice("/apps".length)}${query}`,
          });
        } else {
          expect(missingPlan).toEqual({
            kind: "rewrite-url",
            canonical: `${siteOrigin}${pagePath}`,
          });
        }

        const unavailableReader = readerFor([], 503);
        const unavailablePlan = yield* planListingPage(
          unavailableReader.reader,
          { method: "GET", url, name: parsedPage.value.name },
          getTracker,
          1_200,
        );
        if (pagePath.startsWith("/apps/")) {
          expect(unavailablePlan).toEqual({
            kind: "redirect",
            location: `${siteOrigin}/explore${pagePath.slice("/apps".length)}${query}`,
          });
        } else {
          expect(unavailablePlan).toEqual({
            kind: "rewrite-url",
            canonical: listingFallbackUrl(url),
          });
        }

        expect(listingLegacyRedirect(new URL(`/apps${query}`, siteOrigin))).toEqual(
          Option.some(`${siteOrigin}/explore${query}`),
        );
        expect(listingLegacyRedirect(new URL(`/explore${query}`, siteOrigin))).toEqual(
          Option.none(),
        );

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
          `/explore/${customScope}/${label}`,
          `/explore/@${customScope}/${label}`,
          `/explore/${customScope.toUpperCase()}/${label.toUpperCase()}`,
          `/explore/${customScope}/${label}/`,
          `/apps/${customScope}/${label}`,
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
            customPath === `/explore/${customScope}/${label}`
              ? Option.none()
              : Option.some(`${siteOrigin}/explore/${customScope}/${label}${query}`);
          expect(listingCanonicalRedirect(customPub, customUrl)).toEqual(expectedRedirect);
        }

        const invalidPaths = [
          `/explore/@@${org}/${label}`,
          `/explore/${org}%2Fother/${label}`,
          `/explore/${org}/${label}%2Fother`,
          `/explore/%E0%A4%A/${label}`,
          "/explore/detail",
          "/explore/detail/index.html",
          `/explore/${org}/${label}/extra`,
          `/explore/${org}/${label}/og.png/`,
          `/apps/${org}/${label}/og.png/`,
        ];
        for (const invalid of invalidPaths) {
          expect(listingRoute(invalid)).toEqual(Option.none());
        }
        expect(isListingPagePath("/explore/detail/index.html")).toBe(false);

        const cardFetches: Array<string> = [];
        const docFetches: Array<number> = [];
        const rewrittenPublications: Array<ExploreListing> = [];
        const dispatch = (method: string, pathWithQuery: string, docStatus = 200) => {
          const url = new URL(pathWithQuery, siteOrigin);
          const apiReader = readerFor([communityPub]);
          return dispatchMarketingListing(
            {
              api: apiReader.reader.api,
              cards: () =>
                Effect.succeed({
                  fetch: async (request: Request) => {
                    cardFetches.push(request.url);
                    return new Response(new Uint8Array([137, 80, 78, 71]), {
                      status: 200,
                      headers: { "content-type": "image/png" },
                    });
                  },
                }),
              origin: () => Effect.succeed(apiOrigin),
              fetchDocument: () =>
                Effect.sync(() => {
                  docFetches.push(docStatus);
                  return HttpServerResponse.text("<html></html>", {
                    status: docStatus,
                    contentType: "text/html",
                  });
                }),
              fetchProfileDocument: () =>
                Effect.die("a listing page never reads the publisher profile document"),
              rewriteMeta: (response, _meta, publication) => {
                rewrittenPublications.push(publication);
                return response;
              },
              rewriteProfile: () => {
                throw new Error("a listing page is never rewritten as a publisher profile");
              },
              rewriteUrl: (response) => response,
              waitUntil: (effect) => effect,
              warmTracker: makeWarmCardTracker(),
            },
            {
              method,
              url,
              toWebRequest: () => Effect.succeed(new Request(url, { method })),
            },
          );
        };

        const repeatedQuery = "?ref=x&ref=y";
        for (const legacyDir of [
          `/apps`,
          `/apps/`,
          `/apps${repeatedQuery}`,
          `/apps/${repeatedQuery}`,
        ]) {
          for (const method of ["GET", "HEAD"] as const) {
            const outcome = yield* dispatch(method, legacyDir);
            expect(outcome.kind).toBe("response");
            if (outcome.kind !== "response") continue;
            expect(outcome.response.status).toBe(308);
            const expectedQuery = legacyDir.includes("?") ? repeatedQuery : "";
            expect(outcome.response.headers.location).toBe(`${siteOrigin}/explore${expectedQuery}`);
          }
        }

        const legacyDetailOutcome = yield* dispatch("GET", `/apps/${org}/${label}${repeatedQuery}`);
        expect(legacyDetailOutcome.kind).toBe("response");
        if (legacyDetailOutcome.kind === "response") {
          expect(legacyDetailOutcome.response.status).toBe(308);
          expect(legacyDetailOutcome.response.headers.location).toBe(
            `${siteOrigin}/explore/${org}.${publishingDomain}/${label}${repeatedQuery}`,
          );
        }

        expect(yield* dispatch("POST", "/apps")).toEqual({ kind: "unmatched" });
        expect(yield* dispatch("POST", `/apps/${org}/${label}`)).toEqual({ kind: "unmatched" });

        const legacyCardUrl = `${siteOrigin}/apps/${org}/${label}/og.png`;
        const legacyCardOutcome = yield* dispatch("GET", `/apps/${org}/${label}/og.png`);
        expect(legacyCardOutcome.kind).toBe("response");
        if (legacyCardOutcome.kind === "response") {
          expect(legacyCardOutcome.response.status).toBe(200);
          expect(legacyCardOutcome.response.headers["content-type"]).toBe("image/png");
        }
        expect(cardFetches).toContain(legacyCardUrl);

        rewrittenPublications.length = 0;
        const canonicalPageOutcome = yield* dispatch(
          "GET",
          `/explore/${org}.${publishingDomain}/${label}`,
        );
        expect(canonicalPageOutcome.kind).toBe("response");
        expect(rewrittenPublications).toEqual([communityPub]);

        const trickyPub: ExploreListing = {
          ...communityPub,
          title: `App </script>&\u2028\u2029`,
          description: `<!-- unsafe --> <img src=x> & \u2028`,
        };
        const serialized = serializeBootstrap(trickyPub);
        expect(serialized).not.toMatch(/[<>&\u2028\u2029]/u);
        expect(JSON.parse(serialized)).toEqual(trickyPub);

        docFetches.length = 0;
        const missingAssetOutcome = yield* dispatch(
          "GET",
          `/explore/${org}.${publishingDomain}/${label}`,
          404,
        );
        expect(missingAssetOutcome).toEqual({ kind: "api" });
        expect(docFetches).toEqual([404]);
      }),
    { runs: 40 },
  ),
  "catalog-templates-render": property(
    {
      label: Slug,
      pageVariant: Schema.Literals(["canonical", "short", "at-short", "trailing-slash"]),
      iconOrigin: Schema.Literals([
        "https://catalog.executor.sh",
        "https://elsewhere.example",
        "http://catalog.executor.sh",
      ]),
    },
    ({ label, pageVariant, iconOrigin }) =>
      Effect.gen(function* () {
        const name = Schema.decodeUnknownSync(PackageName)(
          `@executor.${publishingDomain}/${label}`,
        );
        const template = Schema.decodeUnknownSync(ExploreListing)({
          ...makeListing(name, "Catalog Template"),
          commit: undefined,
          did: "did:web:catalog.executor.sh",
          version: "0.0.0",
          icon: {
            cid: sampleCid,
            size: 0,
            mimeType: "image/svg+xml",
            url: `${iconOrigin}/icons/${label}.svg`,
          },
          readme: {
            cid: sampleCid,
            size: 0,
            mimeType: "text/markdown",
            url: `${apiOrigin}/api/registry/catalog-readme?entry=${label}`,
          },
          catalog: { entry: label, source: `https://catalog.executor.sh/apps/${label}.json` },
        });
        const { reader, seenNames } = readerFor([template]);
        const url = new URL(pagePathFor("executor", label, pageVariant), siteOrigin);
        const parsed = listingRoute(url.pathname);
        expect(Option.isSome(parsed)).toBe(true);
        if (Option.isNone(parsed)) return;
        const plan = yield* planListingPage(
          reader,
          { method: "HEAD", url, name: parsed.value.name },
          makeWarmCardTracker(),
          100,
        );
        expect(seenNames).toEqual([name]);
        const canonical = `/explore/executor.${publishingDomain}/${label}`;
        if (pageVariant === "canonical")
          expect(plan).toEqual({
            kind: "rewrite-meta",
            meta: {
              heading: `Catalog Template by executor.${publishingDomain} — Executor`,
              description: "Description for Catalog Template",
              canonical: `${siteOrigin}${canonical}`,
              image: `${siteOrigin}${canonical}/og.png?v=${sampleCid}`,
            },
            listing: template,
          });
        else expect(plan).toEqual({ kind: "redirect", location: `${siteOrigin}${canonical}` });
        expect(
          Schema.decodeUnknownSync(Schema.fromJsonString(ExploreListing))(
            serializeBootstrap(template),
          ),
        ).toEqual(template);
        const iconReads: Array<string> = [];
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
        const icons = Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request, requested) =>
            Effect.sync(() => {
              iconReads.push(requested.href);
              return HttpClientResponse.fromWeb(
                request,
                new Response(svg, { headers: { "content-type": "image/svg+xml" } }),
              );
            }),
          ),
        );
        const drawn = yield* readListingIcon(reader, template).pipe(Effect.provide(icons));
        if (iconOrigin === "https://catalog.executor.sh") {
          expect(drawn).toEqual(
            Option.some(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`),
          );
          expect(iconReads).toEqual([`${iconOrigin}/icons/${label}.svg`]);
        } else {
          expect(drawn).toEqual(Option.none());
          expect(iconReads).toEqual([]);
        }
      }),
  ),
  "publisher-profiles-render": property(
    {
      org: Slug,
      domain: CustomDomain,
      appCount: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 40 })),
      spelling: Schema.Literals([
        "canonical",
        "trailing-slash",
        "short",
        "at-short",
        "encoded-at-short",
        "uppercase-full",
        "legacy-full",
        "legacy-short",
      ]),
      query: Query,
    },
    ({ org, domain, appCount, spelling, query }) =>
      Effect.gen(function* () {
        const handle = `${org}.${publishingDomain}`;
        const customScope = `${domain.label}.${domain.tld}`;
        const apps = Array.from({ length: appCount }, (_, index) =>
          makeListing(
            Schema.decodeUnknownSync(PackageName)(`@${handle}/app-${index}`),
            `App ${index}`,
          ),
        );
        const official = makeListing(
          Schema.decodeUnknownSync(PackageName)("@executor.sh/flighty"),
          "Flighty",
        );
        const custom = makeListing(
          Schema.decodeUnknownSync(PackageName)(`@${customScope}/notes`),
          "Notes",
        );
        const published = [official, ...apps, custom];

        const path = (() => {
          switch (spelling) {
            case "canonical":
              return `/explore/${handle}`;
            case "trailing-slash":
              return `/explore/${handle}/`;
            case "short":
              return `/explore/${org}`;
            case "at-short":
              return `/explore/@${org}`;
            case "encoded-at-short":
              return `/explore/%40${org}`;
            case "uppercase-full":
              return `/explore/${handle.toUpperCase()}`;
            case "legacy-full":
              return `/apps/${handle}`;
            case "legacy-short":
              return `/apps/${org}`;
          }
        })();
        expect(profileRoute(path)).toEqual(Option.some({ handle, card: false }));
        expect(listingRoute(path)).toEqual(Option.none());
        for (const card of [
          `/explore/${handle}/og.png`,
          `/explore/${org}/og.png`,
          `/explore/@${org.toUpperCase()}/og.png`,
          `/apps/${org}/og.png`,
        ]) {
          expect(profileRoute(card)).toEqual(Option.some({ handle, card: true }));
          expect(listingRoute(card)).toEqual(Option.none());
        }
        expect(profileRoute(`/explore/${customScope}`)).toEqual(
          Option.some({ handle: customScope, card: false }),
        );
        expect(profileRoute(`/explore/${customScope}/og.png`)).toEqual(
          Option.some({ handle: customScope, card: true }),
        );
        for (const notProfile of [
          "/explore",
          "/explore/",
          "/explore/detail",
          "/explore/detail/",
          "/explore/profile",
          "/explore/index.html",
          "/explore/%69ndex.html",
          "/explore/%69ndex.html/og.png",
          "/explore/%64etail",
          "/explore/detail/index.html",
          "/explore/detail/og.png",
          `/explore/@@${org}`,
          `/explore/${org}%2Fx`,
          `/explore/${org}/og.png/`,
          `/explore/${handle}/app-0`,
          `/explore/${handle}/app-0/og.png`,
        ])
          expect(profileRoute(notProfile)).toEqual(Option.none());

        const url = new URL(`${path}${query}`, siteOrigin);
        const canonical = `${siteOrigin}/explore/${handle}`;
        const { reader, seenHandles } = publisherReaderFor(published);
        const plan = yield* planProfilePage(reader, { url, handle });
        if (spelling !== "canonical") {
          expect(plan).toEqual({ kind: "redirect", location: `${canonical}${query}` });
          expect(seenHandles).toEqual([]);
        } else {
          expect(seenHandles).toEqual([handle]);
          expect(yield* readPublisher(reader, handle)).toEqual(apps);
          const meta = publisherPageMeta(handle, apps, url);
          expect(plan).toEqual({
            kind: "profile",
            status: 200,
            meta,
            bootstrap: publisherBootstrap(handle, apps),
          });
          expect(meta.heading).toBe(`@${handle} — Executor Explore`);
          expect(meta.canonical).toBe(canonical);
          expect(meta.image).toBe(`${siteOrigin}${publisherCardPath(handle, apps)}`);
          expect(meta.image).toBe(`${canonical}/og.png?v=${publisherRevision(apps)}`);
          expect(meta.description).toContain(
            `${appCount} published app${appCount === 1 ? "" : "s"} by @${handle} on Executor: App 0`,
          );
          const bootstrap = publisherBootstrap(handle, apps);
          expect(bootstrap.count).toBe(appCount);
          expect(bootstrap.listings).toHaveLength(Math.min(appCount, explorePageSize));
          expect(bootstrap.listings.every((item) => packageScope(item.name) === handle)).toBe(true);
          expect(
            Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(
              serializeBootstrap(bootstrap),
            ),
          ).toEqual(JSON.parse(JSON.stringify(bootstrap)));
          expect(publisherCard(handle, apps)).toMatchObject({
            handle,
            kind: "community",
            count: `${appCount} published app${appCount === 1 ? "" : "s"}`,
          });
          expect(publisherCard(handle, apps).apps).toHaveLength(Math.min(appCount, 4));
          expect(publisherRevision(apps.toReversed())).toBe(publisherRevision(apps));
          expect(
            publisherRevision([...apps.slice(1), { ...apps[0]!, cid: `${sampleCid}x` }]),
          ).not.toBe(publisherRevision(apps));
        }

        const canonicalUrl = new URL(`/explore/${handle}${query}`, siteOrigin);
        const missing = yield* planProfilePage(publisherReaderFor([official]).reader, {
          url: new URL(`/explore/nobody-${org}.dev${query}`, siteOrigin),
          handle: `nobody-${org}.dev`,
        });
        expect(missing).toMatchObject({
          kind: "profile",
          status: 404,
          bootstrap: { handle: `nobody-${org}.dev`, count: 0, listings: [] },
        });
        if (missing.kind === "profile") expect(missing.meta.image).toBeUndefined();
        expect(
          yield* planProfilePage(publisherReaderFor(published, 503).reader, {
            url: canonicalUrl,
            handle,
          }),
        ).toEqual({ kind: "rewrite-url", canonical });

        const cardFetches: Array<string> = [];
        const profileDocs: Array<string> = [];
        const rewritten: Array<{ meta: PageMeta; bootstrap: PublisherBootstrap }> = [];
        const dispatch = (
          method: string,
          pathWithQuery: string,
          options: { readonly status?: number; readonly docStatus?: number } = {},
        ) => {
          const target = new URL(pathWithQuery, siteOrigin);
          return dispatchMarketingListing(
            {
              api: publisherReaderFor(published, options.status).reader.api,
              cards: () =>
                Effect.succeed({
                  fetch: async (request: Request) => {
                    cardFetches.push(request.url);
                    return new Response(new Uint8Array([137, 80, 78, 71]), {
                      status: 200,
                      headers: { "content-type": "image/png" },
                    });
                  },
                }),
              origin: () => Effect.succeed(apiOrigin),
              fetchDocument: () => Effect.die("a publisher page reads only its own document"),
              fetchProfileDocument: () =>
                Effect.sync(() => {
                  profileDocs.push(target.pathname);
                  return HttpServerResponse.text("<html></html>", {
                    status: options.docStatus ?? 200,
                    contentType: "text/html",
                  });
                }),
              rewriteMeta: () => {
                throw new Error("a publisher page is never rewritten as a listing");
              },
              rewriteProfile: (response, meta, bootstrap) => {
                rewritten.push({ meta, bootstrap });
                return response;
              },
              rewriteUrl: (response) => response,
              waitUntil: (effect) => effect,
              warmTracker: makeWarmCardTracker(),
            },
            {
              method,
              url: target,
              toWebRequest: () => Effect.succeed(new Request(target, { method })),
            },
          );
        };

        for (const method of ["GET", "HEAD"] as const) {
          const outcome = yield* dispatch(method, `${path}${query}`);
          expect(outcome.kind).toBe("response");
          if (outcome.kind !== "response") continue;
          if (spelling === "canonical") {
            expect(outcome.response.status).toBe(200);
            expect(rewritten.at(-1)?.bootstrap.count).toBe(appCount);
          } else {
            expect(outcome.response.status).toBe(308);
            expect(outcome.response.headers.location).toBe(`${canonical}${query}`);
          }
        }
        const unknown = yield* dispatch("GET", `/explore/nobody-${org}.dev`);
        expect(unknown.kind === "response" ? unknown.response.status : undefined).toBe(404);
        expect(rewritten.at(-1)?.bootstrap).toEqual({
          handle: `nobody-${org}.dev`,
          count: 0,
          listings: [],
        });
        rewritten.length = 0;
        const unavailable = yield* dispatch("GET", `/explore/${handle}`, { status: 503 });
        expect(unavailable.kind === "response" ? unavailable.response.status : undefined).toBe(200);
        expect(rewritten).toEqual([]);
        const docMissing = yield* dispatch("GET", `/explore/${handle}`, { docStatus: 503 });
        expect(docMissing.kind === "response" ? docMissing.response.status : undefined).toBe(503);

        const card = yield* dispatch("GET", `/explore/${org}/og.png`);
        expect(card.kind === "response" ? card.response.headers["content-type"] : undefined).toBe(
          "image/png",
        );
        expect(cardFetches).toEqual([`${siteOrigin}/explore/${org}/og.png`]);
        expect(yield* dispatch("POST", `/explore/${handle}`)).toEqual({ kind: "unmatched" });
        for (const reserved of [
          "/explore/detail",
          "/explore/profile",
          "/explore/index.html",
          "/explore/%69ndex.html",
        ])
          expect(yield* dispatch("GET", reserved)).toEqual({ kind: "unmatched" });
        expect(
          profileDocs.every((doc) => doc === `/explore/${handle}` || doc.includes("nobody")),
        ).toBe(true);
      }),
    { runs: 30 },
  ),
});
