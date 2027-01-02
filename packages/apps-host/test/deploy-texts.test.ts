import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  databaseAhead,
  databaseAheadMessage,
  migratedWithoutAnswer,
  setupHelpUnread,
  stoppedDeploy as stoppedDeployText,
  unfinishedBuild,
  unfinishedLoad,
} from "../src/contracts/deploy-texts.ts";
import { WRITE_LIMITS } from "../src/worker/records.ts";
import { stoppedDeploy } from "../testing/stopped-deploy.ts";
import declarations from "./deploy-texts.verifies.ts";

const once = { runs: 1 };
const olderCodeRuns = /this source lacks|written for the older one will fail/iu;
const notActivated = /not activated|before it was made active|active version keeps running/iu;

tests(declarations, {
  "an-unfinished-build-is-checked-first": property(
    {},
    () =>
      Effect.sync(() => {
        const said = unfinishedBuild("silence", 45);
        expect(said).toContain(
          "The registry sent nothing for 45 seconds while the build read the app's dependencies. Check what this deploy did",
        );
        expect(said).not.toMatch(/; deploy again/iu);
        expect(said).not.toMatch(notActivated);
      }),
    once,
  ),
  "an-unfinished-load-is-checked-first": property({ restarted: Schema.Boolean }, ({ restarted }) =>
    Effect.sync(() => {
      const said = unfinishedLoad("1 minute", restarted);
      expect(said).toContain("The app's code may have run. Check what this deploy did");
      expect(said).not.toMatch(/nothing was deployed|\. Deploy again|restarted the app host/u);
      expect(said.includes("requested an app host restart")).toBe(restarted);
    }),
  ),
  "migrations-without-an-answer-may-be-live": property(
    {},
    () =>
      Effect.sync(() => {
        const said = migratedWithoutAnswer("The app host did not answer.", ["0001_notes"]);
        expect(said).toContain("The new version may be live");
        expect(said).toContain("changed the app's database: 0001_notes.");
        expect(said).not.toMatch(notActivated);
      }),
    once,
  ),
  "a-stopped-deploy-with-migrations-may-be-live": property(
    {},
    () =>
      Effect.sync(() => {
        const said = stoppedDeployText([[1, "notes"]]);
        expect(said).toContain("stopped after running migrations. The version may be live");
        expect(said).toContain("Applied migrations include 0001_notes.");
        expect(said).not.toMatch(olderCodeRuns);
        expect(said).not.toMatch(notActivated);
      }),
    once,
  ),
  "a-stopped-deploy-is-not-called-unchanged": property(
    {},
    () =>
      Effect.gen(function* () {
        const recorded = yield* TestClock.withLive(stoppedDeploy);
        expect(recorded).toEqual([
          expect.stringContaining("may be live and its migrations may have run"),
        ]);
        expect(recorded.join("\n")).not.toMatch(/nothing changed/iu);
        expect(recorded.join("\n")).not.toMatch(notActivated);
      }),
    once,
  ),
  "unread-setup-help-promises-nothing": property(
    {},
    () =>
      Effect.sync(() => {
        expect(setupHelpUnread).toContain("the deploy did not finish");
        expect(setupHelpUnread).not.toMatch(/nothing|could not be reached/iu);
      }),
    once,
  ),
  "a-database-ahead-may-have-its-version-live": property(
    {},
    () =>
      Effect.sync(() => {
        expect(databaseAhead).toContain("The version it deployed may be live");
        expect(databaseAhead).not.toMatch(/that the active version's source lacks/iu);
        expect(databaseAhead).not.toMatch(notActivated);
      }),
    once,
  ),
  "a-database-ahead-is-not-called-older-code": property(
    {},
    () =>
      Effect.sync(() => {
        const said = databaseAheadMessage([[1, "notes"]]);
        expect(said).toContain("after running migrations. The version it deployed may be live");
        expect(said).toContain("Applied migrations include 0001_notes.");
        expect(said).not.toMatch(olderCodeRuns);
        expect(said).not.toMatch(notActivated);
      }),
    once,
  ),
  "a-long-list-of-migrations-keeps-the-warning": property(
    {},
    () =>
      Effect.sync(() => {
        const applied = Array.from(
          { length: 60 },
          (_, index) => [index + 1, "add_a_column_to_notes"] as const,
        );
        for (const said of [
          stoppedDeployText(applied),
          databaseAheadMessage(applied),
          migratedWithoutAnswer(
            "The app host did not answer.",
            applied.map(([, name]) => name),
          ),
        ]) {
          expect(said.length).toBeGreaterThan(WRITE_LIMITS.errorMessageChars);
          expect(said.slice(0, WRITE_LIMITS.errorMessageChars)).toMatch(
            /may be live: check which version the app runs/u,
          );
        }
      }),
    once,
  ),
});
