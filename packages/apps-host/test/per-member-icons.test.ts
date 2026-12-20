import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { activated, listings } from "../testing/per-member-icons.ts";
import declarations from "./per-member-icons.verifies.ts";

tests(declarations, {
  "server-icons-kept-when-tools-are-per-member": property(
    {},
    () =>
      Effect.forEach(
        listings.literals,
        (listing) =>
          Effect.map(activated(listing), (version) => {
            expect(version.activated).toBe(true);
            expect(version.perMember).toBe(listing === "per member");
            expect(version.declared).toHaveLength(2);
            expect(version.appIcons).toEqual(version.declared);
          }),
        { discard: true },
      ),
    { runs: 1 },
  ),
});
