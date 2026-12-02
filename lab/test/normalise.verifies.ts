import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-normaliser",
  kind: "invariant",
  tests: {
    "hides-ids-and-times": {
      title: "normalising hides every id and time, consistently, and nothing else",
      invariant: "normaliser-hides-ids-and-times",
    },
    "hides-shown-times-and-commits": {
      title:
        "with no controlled clock, normalising hides shown times, short commits, durations, addresses and key starts",
      invariant: "normaliser-hides-shown-times-and-commits",
    },
    "hides-generated-ids": {
      title:
        "normalising hides every 32-character id the product's auth generates, whatever its characters",
      invariant: "normaliser-hides-generated-ids",
    },
    "hides-shown-relative-times": {
      title:
        "with no controlled clock, normalising hides every relative time a page shows, from now to years ago",
      invariant: "normaliser-hides-shown-relative-times",
    },
    "hides-bare-clock-times": {
      title: "with no controlled clock, normalising hides a clock time a page shows without a date",
      invariant: "normaliser-hides-bare-clock-times",
    },
  },
} as const satisfies TestFile;
