import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { kindOfNote, refusal } from "@executor-js/utils/release-notes";
import { Effect } from "effect";
import { noteAudience } from "../../scripts/releases/note-audiences.ts";
import { correctedNote, noteCorrections } from "../src/contracts/release-note-corrections.ts";
import declarations from "./release-note-corrections.verifies.ts";

tests(declarations, {
  "every-correction-can-be-published": property(
    {},
    () =>
      Effect.sync(() => {
        const named = noteCorrections.map(({ pullRequest, from }) => `${pullRequest} ${from}`);
        expect(new Set(named).size).toBe(named.length);
        for (const { from, to } of noteCorrections) {
          expect(to).not.toBe(from);
          expect(refusal(to)).toBeUndefined();
          expect(kindOfNote(to).text).toBe(to);
          expect(to.toLowerCase()).not.toBe("none");
          expect(noteAudience(to)).toEqual(noteAudience(from));
        }
      }),
    { runs: 1 },
  ),
  "only-the-named-note-changes": property(
    {},
    () =>
      Effect.sync(() => {
        const corrections = [{ pullRequest: 12, from: "Search is fast.", to: "Search is faster." }];
        const read = (title: string, text: string) => correctedNote(title, text, corrections);
        expect(read("Speed up search (#12)", "Search is fast.")).toBe("Search is faster.");
        expect(read("Speed up search (#12)", "Search is fast now.")).toBe("Search is fast now.");
        expect(read("Speed up search (#123)", "Search is fast.")).toBe("Search is fast.");
        expect(read("Follow up on #12 (#13)", "Search is fast.")).toBe("Search is fast.");
        expect(read("Speed up search", "Search is fast.")).toBe("Search is fast.");
      }),
    { runs: 1 },
  ),
});
