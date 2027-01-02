import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  cloudDeploys,
  ownHostBuild,
  previewApp,
  smallApp,
} from "../testing/new-format-build-memory.ts";
import declarations from "./new-format-build-memory.verifies.ts";

const Build = Schema.Literals([
  "built",
  "refused",
  "out of memory",
  "out of CPU time",
  "disconnected",
]);

const saysNothingChanged = {
  _tag: "VersionBuildFailed",
  message: expect.stringMatching(
    /ran out of memory\..*no new version went live.*Import less of a large package/u,
  ),
  recovery: { action: expect.stringContaining("This deploy created and changed nothing.") },
};
const saysUnknown = {
  _tag: "AppHostUnavailable",
  message: expect.stringContaining("the new version may be live"),
};

tests(declarations, {
  "a-preview-over-memory-is-left-out": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.withRealBuilder;
        const owner = yield* host.organization;
        const deployed = yield* host.deploy(owner, previewApp, { name: "Notes" });
        expect(deployed.failure).toBeUndefined();
        expect(deployed.builds).toEqual(["normal", "lean"]);
        expect(deployed.asked).toEqual(["describe", "deploy"]);
        expect(deployed.warnings).toContainEqual({
          code: "PreviewNotBuilt",
          message: expect.stringContaining("the build ran out of memory with it"),
        });
      }),
    { runs: 1, setup: cloudDeploys },
  ),
  "memory-only-once": property(
    { first: Build, second: Build, into: Schema.Literals(["new app", "update", "copy"]) },
    ({ first, second, into }, { setup: host }) =>
      Effect.gen(function* () {
        const owner = yield* host.organization;
        const name = "App";
        const before =
          into === "update" ? yield* host.deploy(owner, smallApp, { name }) : undefined;
        const live = before?.app === undefined ? undefined : yield* host.liveBuild(before.app.id);
        const names = yield* host.appNames(owner);
        const deployed = yield* host.deploy(
          owner,
          smallApp,
          before?.app !== undefined
            ? { app: before.app.id }
            : into === "copy"
              ? { copyAs: name }
              : { name },
          { script: [first, second] },
        );
        const retried = first === "out of memory";
        expect(deployed.builds).toEqual(retried ? ["normal", "lean"] : ["normal"]);
        const last = retried ? second : first;
        if (last === "built") {
          expect(deployed.failure).toBeUndefined();
          expect(deployed.asked).toEqual(["describe", "deploy"]);
          return;
        }
        expect(deployed.asked).toEqual([]);
        if (before?.app !== undefined) expect(yield* host.liveBuild(before.app.id)).toBe(live);
        expect(yield* host.appNames(owner)).toEqual(names);
        if (last === "refused")
          expect(deployed.failure).toMatchObject({
            _tag: "VersionBuildFailed",
            message: expect.stringContaining("Expected a value"),
          });
        else
          expect(deployed.failure).toMatchObject(
            retried && last !== "disconnected" ? saysNothingChanged : saysUnknown,
          );
        if (
          into !== "update" &&
          last !== "refused" &&
          deployed.failure?._tag === "VersionBuildFailed"
        )
          expect(deployed.failure.recovery?.instructions).toContain("this deploy made no app");
      }),
    { runs: 90, setup: cloudDeploys },
  ),
  "after-the-build-stays-unknown": property(
    {
      stopped: Schema.Literals(["describe", "deploy"]),
      first: Schema.Literals(["built", "out of memory"]),
    },
    ({ stopped, first }, { setup: host }) =>
      Effect.gen(function* () {
        const owner = yield* host.organization;
        const deployed = yield* host.deploy(
          owner,
          smallApp,
          { name: "App" },
          { script: [first, "built"], stopped },
        );
        expect(deployed.builds).toEqual(first === "built" ? ["normal"] : ["normal", "lean"]);
        expect(deployed.failure).toMatchObject(saysUnknown);
        expect(deployed.failure?.reason).not.toContain("no new version went live");
      }),
    { runs: 8, setup: cloudDeploys },
  ),
  "own-hosts-build-once": property({ build: Build }, ({ build }) =>
    Effect.gen(function* () {
      const { sent, answer } = yield* ownHostBuild(build);
      expect(sent).toEqual([null]);
      const answers = build === "built" || build === "refused";
      expect(answer._tag).toBe(answers ? "Success" : "Failure");
      if (answer._tag === "Failure")
        expect(answer.failure.message).toContain("The app host did not answer");
    }),
  ),
});
