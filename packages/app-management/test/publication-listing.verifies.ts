import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-publication-listing",
  kind: "invariant",
  tests: {
    "v1-listing-reports-what-explore-shows": {
      title:
        "a ready Apps v1 app reports the title, version, icon from its build, README and screenshots its listing will show, and no page or preview",
      invariant: "publication-readiness-reports-a-v1-listing",
    },
    "v2-listing-reports-its-icon-page-and-preview": {
      title:
        "a ready Apps v2 app reports its checked ui/icon.svg, and an interactive preview only when it has both a page and a root preview.ts",
      invariant: "publication-readiness-reports-a-v2-listing",
    },
    "listing-skills-use-full-source-and-block-oversize": {
      title:
        "publishing readiness shows every listed skill and blocks an oversize skill file with its path",
      invariant: "publication-readiness-reports-full-skill-listing",
    },
    "listing-screenshots-follow-the-registry": {
      title:
        "a listing's screenshots are the ones package.json names in order, else the images in ui/public/screenshots/ in path order, at most five and each at most 2 MB",
      invariant: "publication-readiness-reports-packed-screenshots",
    },
  },
} as const satisfies TestFile;
