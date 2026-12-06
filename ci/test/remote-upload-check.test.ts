import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./remote-upload-check.verifies.ts";

const pinned = "apps/hosted/cloud/certificates/isrg-root-x1.pem";
const remedy =
  "Rename them, or, after checking each holds no secret, pin it with its blob hash in scripts/remote.ts `allowed`.";

tests(declarations, {
  "secret-like-name-refused": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("remote-upload", {
        files: { "config/app.env": "PORT=1\n", "README.md": "Nothing secret.\n" },
      });
      expect(run.output).toContain("the commit holds paths the upload rules never send");
      expect(run.output).toContain("config/app.env");
      expect(run.output).not.toContain("README.md");
      expect(run.output).toContain(remedy);
      expect(run.exitCode).not.toBe(0);
    }),
  "pinned-path-passes": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("remote-upload", {
        copies: [pinned],
        files: { "README.md": "Nothing secret.\n" },
      });
      expect(run.output).toContain("every tracked path is one bun run remote sends");
      expect(run.exitCode).toBe(0);
    }),
  "stale-pin-refused": () =>
    Effect.gen(function* () {
      const run = yield* runCheck("remote-upload", {
        files: { [pinned]: "not the certificate the pin names\n" },
      });
      expect(run.output).toContain(pinned);
      expect(run.output).toContain(remedy);
      expect(run.exitCode).not.toBe(0);
    }),
});
