import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-rules",
  kind: "invariant",
  tests: {
    "store-writes-only-from-the-pipeline": {
      title:
        "only the release pipeline, pushed to an allowed branch, may write release products; any run of the repository may read",
      invariant: "release-store-writes-only-from-the-pipeline",
    },
    "path-by-what-must-be-built": {
      title:
        "a release promotes when nothing is missing, restamps when only versioned products are, and builds inline otherwise",
      invariant: "release-path-by-what-must-be-built",
    },
    "channels-never-move-back": {
      title:
        "a channel moves only to its own version or a newer one, never back and never across versions that cannot be ordered",
      invariant: "release-channels-never-move-back",
    },
    "publish-order-leaves-nothing-dangling": {
      title:
        "stopped after any step, the publication leaves no channel pointing at something not yet public",
      invariant: "release-publish-order-leaves-nothing-dangling",
    },
    "export-only-allowed-files": {
      title:
        "the public export refuses any file outside the allowed paths, any secret-shaped name and anything but a plain file",
      invariant: "release-export-only-allowed-files",
    },
    "export-names-its-version": {
      title:
        "the exported source names the release version in apps/cli/package.json and bun.lock, and nothing else changes",
      invariant: "release-export-names-its-version",
    },
    "due-release-starts-on-push": {
      title:
        "under the cadence in use, the first push to main after a release falls due starts it, without waiting for the schedule",
      invariant: "release-due-on-push",
    },
    "candidate-cadence": {
      title:
        "a candidate is built only when its cadence, main's changes and the head's own candidate call for one, and none while a release runs",
      invariant: "release-candidate-cadence",
    },
    "publication-held-by-one-run": {
      title:
        "a publication is claimed only when no run holds it, kept by the run that holds it, and refused to every other run",
      invariant: "release-publication-held-by-one-run",
    },
    "decided-before-building": {
      title:
        "a release or candidate is refused before anything builds when its version is public or passed, its commit is released, the workflows are not its own, or (for a release) another run holds the publication",
      invariant: "release-decided-before-building",
    },
    "export-no-private-details": {
      title:
        "the public export refuses a line holding an account subdomain, a tailnet address or a home directory, and nothing else",
      invariant: "release-export-no-private-details",
    },
  },
} as const satisfies TestFile;
