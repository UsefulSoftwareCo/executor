import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-machine-inputs",
  kind: "invariant",
  tests: {
    "keys-follow-pins-not-checkouts": {
      title:
        "a machine-input cache key changes exactly when the pins or sources it is made from change, and two checkouts with the same ones share every key wherever they sit",
      invariant: "machine-input-keys-follow-pins-not-checkouts",
    },
    "the-base-side-is-given-the-images-only-it-needs": {
      title:
        "a base commit is prepared exactly the images its own Dockerfile builds from that the head's caches do not hold, none when it shares the head's Dockerfile and stage files, under a key made from that list alone",
      invariant: "machine-inputs-base-side-is-given-the-images-only-it-needs",
    },
    "the-record-says-what-was-saved": {
      title:
        "the inputs job's record calls a cache saved only when it was found already or this job made it and its save succeeded",
      invariant: "machine-input-record-says-what-was-saved",
    },
  },
} as const satisfies TestFile;
