import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-github-skills",
  kind: "invariant",
  tests: {
    "frontmatter-compatibility": {
      title: "fileSkill normalizes optional frontmatter and keeps the original SKILL.md",
      invariant: "apps-skill-frontmatter-compatibility",
    },
    "large-catalog": {
      title:
        "GitHub caches 20 MB of text from 5,000 files with long paths and reports omitted binaries and invalid skills",
      invariant: "apps-github-skills-large-catalog",
    },
    "transfer-budget": {
      title:
        "Git data and omitted files count toward the same download limit with and without a cache",
      invariant: "apps-github-skills-transfer-budget",
    },
    "load-errors": {
      title:
        "GitHub reports a document path when no skill loads and preserves raw file request failures",
      invariant: "apps-github-skills-load-errors",
    },
  },
} as const satisfies TestFile;
