import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-packaged-skills",
  kind: "invariant",
  tests: {
    "a-readable-skill-is-kept": {
      title:
        "a skill whose header has Windows line ends, a description over several lines, a colon in it or no name is packaged with that description, and one without a usable name or description is left out with its file and the reason while the others stay",
      invariant: "apps-host-packages-every-readable-skill",
    },
    "a-large-header-is-not-parsed": {
      title:
        "a skill whose header is past the limit is left out by name without being parsed, whatever the header holds",
      invariant: "apps-host-parses-a-limited-skill-header",
    },
    "headers-past-the-total-are-read-by-line": {
      title:
        "once an app's skill headers reach their total, the rest are read line by line: a description on one line is served, and one over several lines is left out by name",
      invariant: "apps-host-parses-limited-skill-headers-together",
    },
    "a-failing-yaml-reader-fails-no-deploy": {
      title:
        "when the YAML reader cannot be loaded or fails in any way, only the skills it was needed for are left out, by name",
      invariant: "apps-host-packages-skills-without-yaml",
    },
    "many-left-out-skills-stay-one-answer": {
      title:
        "with hundreds of skills left out, the first twenty are named with their reasons and the rest in one message of limited length",
      invariant: "apps-host-limits-left-out-skill-messages",
    },
    "a-line-never-takes-the-next-one": {
      title:
        "in a header read line by line, an empty name gives the folder's name and an empty description leaves the skill out, and neither takes the line below",
      invariant: "apps-host-reads-one-line-of-a-skill-header",
    },
  },
} as const satisfies TestFile;
