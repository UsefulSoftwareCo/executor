import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./public-export-check.verifies.ts";

const links = ["ci/scripts/check-public-export.ts"];
const untracked = { ".gitignore": "/scripts\n/ci/scripts\n" };

tests(declarations, {
  "refused-line-named": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("public-export", {
        links,
        files: {
          ...untracked,
          "README.md": "# Example\n\nBuild it in /home/alice/work first.\n",
          "packages/ok.md": "Nothing private here.\n",
        },
      });
      expect(run.output).toContain("README.md:3 holds a home directory: /home/alice/");
      expect(run.output).not.toContain("packages/ok.md");
      expect(run.exitCode).not.toBe(0);
    }),
  "file-outside-the-allowed-set-named": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("public-export", {
        links,
        files: {
          ...untracked,
          "README.md": "Nothing private here.\n",
          "NEW.md": "Nothing private here.\n",
        },
      });
      expect(run.output).toContain("NEW.md is outside the allowed set of public paths");
      expect(run.output).not.toContain("README.md");
      expect(run.exitCode).not.toBe(0);
    }),
  "excepted-file-passes": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("public-export", {
        links,
        files: {
          ...untracked,
          "ci/test/release-rules.test.ts": 'const example = "cd /home/alice/work";\n',
          "README.md": "Nothing private here.\n",
        },
      });
      expect(run.output).toContain("none holds an account subdomain");
      expect(run.exitCode).toBe(0);
    }),
});
