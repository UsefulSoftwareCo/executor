import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck, type CheckInput } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./release-images.verifies.ts";

const node =
  "node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c";
const workspace = (collector: string): CheckInput => ({
  links: ["ci/scripts/check-release-images.ts"],
  files: {
    "apps/hosted/self-host/Dockerfile": `FROM ${node} AS build\n`,
    "packages/browser/Dockerfile": `FROM ${node}\n`,
    "ci/docker/collector.Dockerfile": collector,
    ".github/workflows/release-pipeline.yml": "jobs: {}\n",
  },
});

tests(declarations, {
  "tag-only-base-named": () =>
    Effect.gen(function* () {
      const run = yield* runCheck(
        "release-images",
        workspace(`FROM ${node} AS build\nFROM golang:1.27.2-bookworm AS native\nFROM scratch\n`),
      );
      expect(run.output).toContain(
        "ci/docker/collector.Dockerfile:2 names golang:1.27.2-bookworm without a digest",
      );
      expect(run.output).not.toContain("Dockerfile:1 names");
      expect(run.exitCode).not.toBe(0);
    }),
  "digests-pass": () =>
    Effect.gen(function* () {
      const run = yield* runCheck(
        "release-images",
        workspace(
          `FROM ${node} AS build\nFROM build AS next\nFROM scratch\nCOPY --from=next /a /a\n`,
        ),
      );
      expect(run.output).toContain("each named by digest");
      expect(run.exitCode).toBe(0);
    }),
});
