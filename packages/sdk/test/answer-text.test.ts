import { serialize } from "node:v8";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  encodeLoadedBuild,
  runnerResult,
  serveAppRunner,
} from "../src/implementation/remote-app-runner.ts";
import declarations from "./answer-text.verifies.ts";

const build = encodeLoadedBuild({ mainModule: "app.js", modules: {}, protocol: 12 });
const answers = (value: Schema.Json) =>
  serveAppRunner({ invoke: () => Effect.die("unused"), declare: () => Effect.succeed(value) }, () =>
    Effect.die("unused"),
  ).declare(build, {});

const Piece = Schema.Literals([
  "a",
  "Z ",
  "\\",
  '"',
  "\n",
  "\u0000",
  "é",
  "…",
  "’",
  "客户",
  "😀",
  "\ud83d",
]);
const Row = Schema.Struct({
  key: Schema.Array(Piece).check(Schema.isMaxLength(4)),
  text: Schema.Array(Piece).check(Schema.isMaxLength(12)),
  filler: Schema.Literals(["", "plain words ", "naïve café ", "客户询问订单状态"]),
  times: Schema.Literals([0, 1, 40, 400]),
});

tests(declarations, {
  "answers-travel-in-the-smaller-form": property(
    { rows: Schema.Array(Row).check(Schema.isMaxLength(6)) },
    ({ rows }) =>
      Effect.gen(function* () {
        const value = rows.map(({ key, text, filler, times }) => ({
          [`k${key.join("")}`]: text.join("") + filler.repeat(times),
        }));
        const plain = JSON.stringify({ ok: true, value });
        const reply = yield* answers(value);

        expect(yield* runnerResult(Effect.succeed(reply))).toEqual(value);
        const escaped = plain.length + 5 * (plain.match(/[^\0-\u007f]/g)?.length ?? 0);
        const header = 16;
        expect(serialize(reply).length).toBeLessThanOrEqual(
          Math.min(serialize(plain).length, /[^\0-\u00ff]/.test(plain) ? escaped : plain.length) +
            header,
        );
      }),
    { runs: 200 },
  ),
  "answers-too-large-stay-refused": property(
    {
      short: Schema.Union([
        Schema.Literal(1_000),
        Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 12 })),
      ]),
    },
    ({ short }) =>
      Effect.gen(function* () {
        const limit = 32 * 1024 * 1024;
        const envelope = JSON.stringify({ ok: true, value: "" }).length;
        const value = "…".padEnd(limit / 2 - envelope - short, "a");
        const plain = serialize(JSON.stringify({ ok: true, value })).length;
        const sent = serialize(yield* answers(value)).length;

        if (plain > limit) expect(sent).toBe(plain);
        if (short === 1_000) expect(sent).toBeLessThan(limit * 0.51);
      }),
    { runs: 24 },
  ),
});
