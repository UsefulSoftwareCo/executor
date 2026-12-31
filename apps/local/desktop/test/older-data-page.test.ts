import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  needsAnotherVersion,
  recoveryActions,
  recoveryUrl,
} from "../src/implementation/recovery.ts";
import declarations from "./older-data-page.verifies.ts";

tests(declarations, {
  "offers-the-guide-and-no-reset": property({ detail: Schema.String }, ({ detail }) =>
    Effect.sync(() => {
      const recovery = { stage: "configuration", reason: "older-data", detail } as const;
      expect(recoveryActions(recovery)).toEqual(["guide", "restart", "quit"]);
      const shown = decodeURIComponent(recoveryUrl(recovery));
      expect(shown).toContain("Your data has not been changed.");
      expect(shown).not.toContain("executor-recovery:reset");
    }),
  ),
  "newer-data-says-to-update-and-offers-no-reset": property(
    { detail: Schema.String },
    ({ detail }) =>
      Effect.sync(() => {
        const recovery = { stage: "configuration", reason: "newer-data", detail } as const;
        expect(recoveryActions(recovery)).toEqual(["restart", "logs", "quit"]);
        expect(needsAnotherVersion(recovery), "no reset in the menu either").toBe(true);
        const shown = decodeURIComponent(recoveryUrl(recovery));
        expect(shown).toContain("Update Executor");
        expect(shown).toContain("Your data has not been changed.");
        expect(shown).not.toContain("executor-recovery:reset");
      }),
  ),
});
