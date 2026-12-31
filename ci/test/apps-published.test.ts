import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { runCommand } from "@executor-js/lab/patched-copy";
import { repositoryRoot } from "@executor-js/test-policy";
import { Effect, FileSystem, Path } from "effect";
import declarations from "./apps-published.verifies.ts";

const registry = "https://registry.npmjs.org";
const job = {
  GITHUB_ACTIONS: "true",
  GITHUB_JOB: "publish",
  GITHUB_WORKFLOW_REF:
    "UsefulSoftwareCo/executor-next/.github/workflows/apps-publish.yml@refs/heads/main",
};
const shell = { GITHUB_ACTIONS: "", GITHUB_JOB: "", GITHUB_WORKFLOW_REF: "", CI: "true" };

tests(declarations, {
  "only-the-publish-job": property(
    {},
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped();
        const workflow = yield* fs.readFileString(
          path.join(repositoryRoot, ".github/workflows/apps-publish.yml"),
        );
        expect(workflow).toContain("  publish:\n");
        expect(workflow).toContain("uses: ./.github/actions/apps-publish");
        expect(workflow).toContain("destination: public");
        const action = yield* fs.readFileString(
          path.join(repositoryRoot, ".github/actions/apps-publish/action.yml"),
        );
        expect(action).toContain("node scripts/releases/apps-published.ts --publish");
        const script = path.join(repositoryRoot, "scripts/releases/apps-published.ts");
        const run = (env: Record<string, string>, destination: string, publish = true) =>
          runCommand(process.execPath, [script, ...(publish ? ["--publish"] : [])], {
            cwd,
            env: { ...env, APPS_REGISTRY: destination, NPM_TOKEN: "" },
          });
        const refused = "Publish apps from main with the Apps publish workflow in GitHub Actions.";
        const missing = "packages/apps/dist is missing";
        for (const result of [
          yield* run(shell, registry),
          yield* run(shell, registry + "/"),
          yield* run(shell, "http://127.0.0.1.example.org"),
          yield* run({ ...job, GITHUB_JOB: "split" }, registry),
          yield* run(
            {
              ...job,
              GITHUB_WORKFLOW_REF: job.GITHUB_WORKFLOW_REF.replace(
                "apps-publish.yml",
                "release.yml",
              ),
            },
            registry,
          ),
        ]) {
          expect(result.exitCode).not.toBe(0);
          expect(result.output).toContain(refused);
          expect(result.output).not.toContain(missing);
        }
        for (const result of [
          yield* run(job, registry),
          yield* run(shell, "http://127.0.0.1:4873"),
          yield* run(shell, registry, false),
        ]) {
          expect(result.output).toContain(missing);
          expect(result.output).not.toContain(refused);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 1 },
  ),
});
