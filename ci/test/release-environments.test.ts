import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck, type CheckInput } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./release-environments.verifies.ts";

const fails =
  (input: CheckInput, ...named: ReadonlyArray<string>) =>
  () =>
    Effect.gen(function* () {
      const run = yield* runCheck("release-environments", input);
      for (const name of named) expect(run.output).toContain(name);
      expect(run.exitCode).not.toBe(0);
    });

const links = [
  "node_modules",
  "ci/scripts/check-release-environments.ts",
  "ci/src/contracts/release-environments.ts",
];

tests(declarations, {
  "publish-without-split-check": fails(
    {
      links,
      files: {
        ".github/workflows/apps.yml": [
          "on:",
          "  push:",
          "jobs:",
          "  split:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: node ci/src/cli.ts release split-check",
          "  publish:",
          "    runs-on: ubuntu-latest",
          "    environment: publish",
          "    steps:",
          "      - run: echo publishing",
          "",
        ].join("\n"),
      },
    },
    ".github/workflows/apps.yml job publish can run in the publish environment without release split-check before it",
  ),
  "signing-through-an-unguarded-call": fails(
    {
      links,
      files: {
        ".github/workflows/candidate.yml": [
          "on:",
          "  schedule:",
          "    - cron: '*/30 * * * *'",
          "jobs:",
          "  split:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: node ci/src/cli.ts release split-check",
          "  build:",
          "    uses: ./.github/workflows/pipeline.yml",
          "    with:",
          "      signing-environment: signing",
          "",
        ].join("\n"),
        ".github/workflows/pipeline.yml": [
          "on:",
          "  workflow_call:",
          "    inputs:",
          "      signing-environment:",
          "        type: string",
          "        required: true",
          "jobs:",
          "  mac:",
          "    runs-on: macos-15",
          "    environment: ${{ inputs.signing-environment }}",
          "    steps:",
          "      - run: echo signing",
          "",
        ].join("\n"),
      },
    },
    ".github/workflows/pipeline.yml job mac can run in the signing environment without release split-check before it in the run (started by .github/workflows/candidate.yml)",
  ),
  "docker-before-its-own-store": fails(
    {
      links,
      files: {
        ".github/workflows/release-pipeline.yml": [
          "on:",
          "  workflow_call:",
          "jobs:",
          "  linux:",
          "    runs-on: ubuntu-24.04",
          "    steps:",
          "      - run: docker run golang:1.27.2-bookworm go version",
          "      - uses: ./.github/actions/docker-store",
          "",
        ].join("\n"),
      },
    },
    ".github/workflows/release-pipeline.yml job linux reaches Docker at step 1",
  ),
  "docker-through-an-action": fails(
    {
      links,
      files: {
        ".github/workflows/release.yml": [
          "on:",
          "  workflow_dispatch:",
          "jobs:",
          "  publish:",
          "    runs-on: ubuntu-24.04",
          "    steps:",
          "      - uses: ./.github/actions/publishes",
          "",
        ].join("\n"),
        ".github/actions/publishes/action.yml": [
          "runs:",
          "  using: composite",
          "  steps:",
          "    - shell: bash",
          "      run: skopeo copy oci-archive:image.tar docker://example.invalid/image",
          "",
        ].join("\n"),
      },
    },
    ".github/workflows/release.yml job publish reaches Docker at step 1 (./.github/actions/publishes)",
  ),
});
