import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  savedDeliveryLines,
  shownCounts,
} from "../src/implementation/dashboard/saved-deliveries.ts";
import declarations from "./saved-deliveries.verifies.ts";

const none = { waiting: 0, handled: 0, failed: 0, unclear: 0, expired: 0 };
const quiet = { waiting: undefined, handled: undefined, problems: [], note: undefined };
const note = "GitHub may show “Delivered”. Redelivery closes 3 days after the original attempt.";
const failed = {
  count: 1,
  label: "Failed in the app",
  action: "Fix the app. Check for partial work and redeliver only what’s missing.",
};
const unclear = {
  count: 1,
  label: "May not have arrived",
  action: "Check the app first. Redeliver only what’s missing.",
};

tests(declarations, {
  "says-what-to-do": property({}, () =>
    Effect.sync(() => {
      const counts = { ...none, failed: 1 };
      for (const status of ["active", "pending", "setup-required"] as const)
        expect(shownCounts(status, counts)).toBe(counts);
      for (const status of ["stopping", "disabled", "stopped"] as const)
        expect(shownCounts(status, counts)).toBeUndefined();
      expect(savedDeliveryLines(none)).toEqual(quiet);
      expect(savedDeliveryLines({ ...none, waiting: 1 })).toEqual({
        ...quiet,
        waiting: "1 GitHub delivery waiting",
      });
      expect(savedDeliveryLines({ ...none, handled: 1 })).toEqual({
        ...quiet,
        handled: "1 GitHub delivery sent later",
      });
      expect(savedDeliveryLines({ ...none, failed: 1 })).toEqual({
        ...quiet,
        problems: [failed],
        note,
      });
      expect(savedDeliveryLines({ ...none, unclear: 1 })).toEqual({
        ...quiet,
        problems: [unclear],
        note,
      });
      expect(
        savedDeliveryLines({ waiting: 12, handled: 408, failed: 2, unclear: 1, expired: 3 }),
      ).toEqual({
        waiting: "12 waiting",
        handled: "408 sent later",
        problems: [
          {
            count: 3,
            label: "Never arrived",
            action: "The app was busy for 24 hours. Redeliver from GitHub if still available.",
          },
          { ...failed, count: 2 },
          unclear,
        ],
        note,
      });
    }),
  ),
});
