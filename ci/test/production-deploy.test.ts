import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import {
  checkCloudDeploy,
  receiptSetting,
  incidentSettings,
  packageDeployRefused,
  planArguments,
} from "@executor-js/hosted-cloud/production-deploy";
import { Stage } from "alchemy/Stage";
import { ConfigProvider, Effect, Exit, FileSystem, Path, Redacted } from "effect";
import { Prompt } from "effect/cli";
import { prepareDeploy } from "../src/implementation/production-deploy.ts";
import declarations from "./production-deploy.verifies.ts";

const request = {
  stage: "v2",
  branch: "main",
  bundles: null,
  githubOutage: false,
  artifactRun: true,
  landedAt: null,
  recordFile: null,
};
const incident = { ...request, githubOutage: true, artifactRun: false };
const host = "darwin";
const terminal = (answer: string, interactive = true) => ({
  interactive,
  answer: Prompt.succeed(Redacted.make(answer)),
});
const actions = { CI: "true", GITHUB_ACTIONS: "true", GITHUB_JOB: "deploy", GITHUB_RUN_ID: "123" };
const alchemy = (env: Record<string, string>, stage?: string, args: string[] = ["deploy"]) => {
  const check = checkCloudDeploy(env, host, args).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
  );
  return stage === undefined ? check : check.pipe(Effect.provideService(Stage, stage));
};

tests(declarations, {
  "only-actions-or-a-fresh-local-build": property({}, () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      expect(packageDeployRefused(["--stage", "v2"], { CI: "true" })).toBe(true);
      expect(packageDeployRefused(["--stage=v2"], {})).toBe(true);
      expect(packageDeployRefused([], { ALCHEMY_STAGE: "v2" })).toBe(true);
      expect(packageDeployRefused(["--stage", "test-one"], { ALCHEMY_STAGE: "v2" })).toBe(false);
      yield* alchemy({}, "v2", planArguments("v2"));
      const neverBuild = () => Effect.die("unexpected build");
      const shells: Record<string, string>[] = [
        {},
        { CI: "true" },
        { ...actions, GITHUB_JOB: "test" },
      ];
      for (const env of shells) {
        const refused = yield* Effect.result(prepareDeploy(request, root, env, host, neverBuild));
        expect(refused._tag).toBe("Failure");
        if (refused._tag === "Failure")
          expect(refused.failure.message).toBe(
            "Deploy v2 through the Cloud deploy workflow in GitHub Actions or follow the incident runbook during a GitHub outage.",
          );
        expect(Exit.isFailure(yield* Effect.exit(alchemy(env, "v2")))).toBe(true);
        expect(Exit.isFailure(yield* Effect.exit(alchemy({ ...env, ALCHEMY_STAGE: "v2" })))).toBe(
          true,
        );
      }
      const workflow = yield* fs.readFileString(
        path.join(process.cwd(), ".github/workflows/cloud-deploy.yml"),
      );
      expect(workflow).toContain("jobs:\n  deploy:");
      expect(workflow).toContain("push:\n    branches: [main]");
      expect(workflow).toContain("workflow_dispatch:");
      expect(workflow).toContain("workflow_call:");
      expect(workflow).toContain("node ci/src/cli.ts cloud deploy --stage");
      for (const [event, title] of [
        ["push", "Merge a PR"],
        ["workflow_dispatch", "Manual deploy from main"],
        ["workflow_call", "Called workflow"],
        ["push", "Revert a PR"],
        ["push", "Revert the production deploy guard"],
        ["push", "First fix after a rollback"],
      ] as const) {
        const job = { ...actions, GITHUB_EVENT_NAME: event, GITHUB_REF: "refs/heads/main" };
        expect(yield* prepareDeploy(request, root, job, host, neverBuild), title).toBeNull();
        yield* alchemy(job, "v2");
      }
      expect(
        yield* prepareDeploy({ ...request, stage: "test-one" }, root, {}, host, neverBuild),
      ).toBeNull();
      yield* alchemy({ ALCHEMY_STAGE: "v2" }, "test-one");

      for (const env of [{ EXECUTOR_DEPLOY_BUNDLES: "old" }, { EXECUTOR_APPS_FRAMEWORK: "old" }])
        expect(
          (yield* Effect.flip(prepareDeploy(incident, root, env, host, neverBuild))).message,
        ).toContain("locally");
      for (const extra of [{ bundles: "old" }, { artifactRun: true }])
        expect(
          (yield* Effect.flip(prepareDeploy({ ...incident, ...extra }, root, {}, host, neverBuild)))
            .message,
        ).toContain("locally");
      const incomplete = yield* Effect.flip(
        prepareDeploy(incident, root, { BETTER_AUTH_SECRET: "hidden" }, host, neverBuild),
      );
      expect(incomplete.message).toContain("EXECUTOR_ENCRYPTION_KEY");
      expect(incomplete.message).toContain("cloud rollback");
      expect(incomplete.message).not.toContain("hidden");
      const env = Object.fromEntries(incidentSettings.map((name) => [name, "fixture"]));
      expect(
        (yield* Effect.flip(prepareDeploy(incident, root, env, "linux", neverBuild))).message,
      ).toContain("own Mac");
      const stale = [
        "packages/apps/dist",
        "apps/hosted/cloud/.generated/site",
        "apps/docs/dist",
        "apps/marketing/dist",
        "apps/hosted/cloud/web/dist",
      ];
      for (const name of stale) {
        yield* fs.makeDirectory(path.join(root, name), { recursive: true });
        yield* fs.writeFileString(path.join(root, name, "old"), "stale");
      }
      for (const confirmation of [
        terminal("deploy v2", false),
        terminal(""),
        terminal("wrong-private-input"),
      ]) {
        const denied = yield* Effect.flip(
          prepareDeploy(incident, root, env, host, neverBuild, confirmation),
        );
        expect(denied.message).toBe(
          "Confirm the production rebuild in a local terminal outside an agent session or use cloud rollback.",
        );
        expect(yield* fs.readFileString(path.join(root, "packages/apps/dist/old"))).toBe("stale");
      }
      for (const name of [
        "AI_AGENT",
        "CLAUDECODE",
        "CODEX_THREAD_ID",
        "OPENCODE",
        "SSH_CONNECTION",
        "CI",
        "GITHUB_ACTIONS",
      ]) {
        const denied = yield* Effect.flip(
          prepareDeploy(
            incident,
            root,
            { ...env, [name]: "true" },
            host,
            neverBuild,
            terminal("deploy v2"),
          ),
        );
        expect(denied.message).toContain("local terminal outside an agent session");
      }
      const built = yield* prepareDeploy(
        incident,
        root,
        env,
        host,
        (directory) =>
          Effect.gen(function* () {
            for (const name of stale) expect(yield* fs.exists(path.join(root, name))).toBe(false);
            yield* fs.makeDirectory(directory);
            yield* fs.writeFileString(path.join(directory, "manifest.json"), "fresh");
          }),
        terminal("deploy v2"),
      );
      if (built === null) throw new Error("missing local build");
      const child = { EXECUTOR_DEPLOY_BUNDLES: built.directory, [receiptSetting]: built.receipt };
      yield* alchemy(child, "v2");
      expect(Exit.isFailure(yield* Effect.exit(alchemy(child, "v2")))).toBe(true);
      expect(
        yield* Effect.flip(
          prepareDeploy(
            incident,
            root,
            env,
            host,
            () => Effect.fail("broken build"),
            terminal("deploy v2"),
          ),
        ),
      ).toBe("broken build");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
});
