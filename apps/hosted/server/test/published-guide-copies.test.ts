import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { guide, guideReader, guideServer, unavailable } from "../testing/published-guides.ts";
import declarations from "./published-guide-copies.verifies.ts";

const inputs = {
  file: Schema.Literals(["SKILL.md", "page.md", "data.md"]),
  startMinute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 })),
  restMinutes: Schema.Int.check(Schema.isBetween({ minimum: 60, maximum: 600 })),
};

const scene = (startMinute: number) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(startMinute * 60_000);
    const first = yield* guideServer("First", clock.clock);
    const second = yield* guideServer("Second", clock.clock);
    const read = yield* guideReader;
    expect((yield* read(first)).files).toEqual(guide("First"));
    return { clock, first, second, read };
  });

tests(declarations, {
  "whole-again-within-the-hour": property(
    { ...inputs, keptBefore: Schema.Boolean },
    ({ file, startMinute, restMinutes, keptBefore }) =>
      Effect.gen(function* () {
        const { clock, first, second, read } = yield* scene(startMinute);
        const turns = [
          { from: first, to: second, text: "Second" },
          { from: second, to: first, text: "First" },
        ];
        for (const { from, to, text } of turns) {
          const mixed = yield* read(to, {
            except: { file, server: from },
            unchangingIndex: keptBefore,
          });
          expect(mixed.files).not.toEqual(guide(text));
          expect(mixed.files).not.toBe("failed");
          yield* clock.advance(`${restMinutes} minutes`);
          expect((yield* read(to)).files).toEqual(guide(text));
          expect(yield* read(to)).toEqual({ files: guide(text), requests: 1 });
        }
      }),
  ),
  "failed-renewal-keeps-the-whole-copy": property(inputs, ({ file, startMinute, restMinutes }) =>
    Effect.gen(function* () {
      const { clock, first, second, read } = yield* scene(startMinute);
      const failed = yield* read(second, { except: { file, server: unavailable } });
      expect(failed.files).toBe("failed");
      expect(yield* read(first)).toEqual({ files: guide("First"), requests: 1 });
      yield* clock.advance(`${restMinutes} minutes`);
      const renewal = yield* read(first, { except: { file, server: unavailable } });
      expect(renewal.files).toBe("failed");
      expect((yield* read(first)).files).toEqual(guide("First"));
    }),
  ),
});
