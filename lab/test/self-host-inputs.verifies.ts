import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-self-host-inputs",
  kind: "invariant",
  tests: {
    "a-stage-is-named-by-its-inputs": {
      title:
        "a prebuilt self-host stage's tag changes exactly when the Dockerfile, which pins its base images, or a file its COPY lines name changes, and names a registry no build can reach",
      invariant: "self-host-stage-is-named-by-its-inputs",
    },
    "a-build-asks-only-for-images-it-still-reads": {
      title:
        "a self-host build handed some stages asks for the base images of the stages it still builds and no others, names a digest-pinned one by a tag under that registry, and hands each given stage and the package cache to Docker by name",
      invariant: "self-host-build-asks-only-for-images-it-still-reads",
    },
    "an-older-dockerfile-is-given-only-what-it-names": {
      title:
        "a checkout whose Dockerfile lacks some of the stages or the cached install, as a base commit's may, is handed only the stages and package cache its Dockerfile names",
      invariant: "self-host-build-is-given-only-what-its-dockerfile-names",
    },
    "the-install-is-given-what-bun-lock-resolves": {
      title:
        "the packages linked for the image's install are every cache entry of every package bun.lock resolves from the image's workspaces, through aliases and nested entries, and none that only other workspaces reach",
      invariant: "self-host-install-is-given-what-bun-lock-resolves",
    },
  },
} as const satisfies TestFile;
