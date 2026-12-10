import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-public-listing",
  kind: "invariant",
  tests: {
    "routes-resolve-and-canonicalize": {
      title:
        "short, @-prefixed, mixed-case, legacy /apps, and custom-domain listing URLs resolve to the published app, redirect non-canonical page URLs, and never advertise /explore/detail",
      invariant: "cloud-public-listing-routes-resolve-and-canonicalize",
    },
    "catalog-templates-render": {
      title:
        "a catalog template's listing page resolves, canonicalizes and carries its title, publisher, page and versioned card, survives the page's bootstrap, and its card draws its icon inline from HTTPS on its catalog source's origin and reads none from the registry or any other origin",
      invariant: "cloud-public-listing-catalog-templates-render",
    },
    "publisher-profiles-render": {
      title:
        "publisher profile and card URLs resolve by full handle, custom domain or short, @-prefixed, mixed-case or legacy /apps spelling, redirect to the canonical /explore/<handle>, carry the publisher's meta, versioned card and first ranked page of listings, answer 404 for a handle with nothing published, and never claim reserved Explore paths",
      invariant: "cloud-public-listing-publisher-profiles-render",
    },
  },
} as const satisfies TestFile;
