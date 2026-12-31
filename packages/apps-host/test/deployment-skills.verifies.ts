import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-deployment-skills",
  kind: "invariant",
  tests: {
    "a-deploy-between-the-reads-keeps-one-version": {
      title:
        "listing, bundling or reading an app's skills while a deploy lands answers with the first version's skills under the first version's id",
      invariant: "apps-host-skills-of-the-version-in-hand",
    },
    "a-retry-serves-the-new-version": {
      title:
        "a skills listing the old version could not answer because it was being replaced is answered with the new version's packaged and served skills",
      invariant: "apps-host-skills-retry-reads-the-new-version",
    },
    "tools-never-read-skills": {
      title:
        "tools/list in every tool mode, a search and a tool call read no packaged skills, and a skills listing reads them once",
      invariant: "apps-host-tools-read-no-skills",
    },
    "list-bundle-and-read-agree": {
      title:
        "listing, bundling and reading serve every packaged and catalog skill with one revision, which packaged skills alone had before",
      invariant: "apps-host-skills-content-and-revision",
    },
    "one-order-whatever-the-app-registers-first": {
      title:
        "an app whose own server lists its skills in another order from one request to the next is listed, bundled and read in one order under one revision",
      invariant: "apps-host-served-skills-keep-one-order",
    },
    "a-removed-app-fails": {
      title:
        "an app removed while its skills are being read fails that request instead of answering that it has none",
      invariant: "apps-host-skills-of-a-removed-app-fail",
    },
  },
} as const satisfies TestFile;
