import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { loginPath } from "../src/implementation/login-path.ts";
import { shells } from "../testing/login-shells.ts";
import declarations from "./login-path.verifies.ts";

const ordinary = "/usr/bin:/bin";
const found = `${ordinary}:/from/login`;
const answers = `PATH=/from/login exec /bin/sh -c "$2"`;
const partial = `PATH=/from/login /bin/sh -c "$2" | head -c 25`;

const path = (lookup: () => Promise<string | undefined>) => Effect.promise(lookup);

tests(declarations, {
  "only-an-answer-is-kept": property(
    {},
    () =>
      Effect.gen(function* () {
        const shell = yield* shells;

        const good = shell("good");
        good.does(answers);
        const lookup = loginPath("linux", { SHELL: good.file, PATH: ordinary });
        expect(yield* Effect.all([path(lookup), path(lookup)], { concurrency: 2 })).toEqual([
          found,
          found,
        ]);
        expect(yield* path(lookup)).toBe(found);
        expect(
          yield* path(loginPath("win32", { SHELL: good.file, PATH: ordinary })),
        ).toBeUndefined();
        expect(good.asked()).toBe(1);

        for (const [name, script] of [
          ["silent", "exit 0"],
          ["partial", partial],
          ["missing", undefined],
        ] as const) {
          const failing = shell(name);
          if (script !== undefined) failing.does(script);
          const again = loginPath("linux", { SHELL: failing.file, PATH: ordinary });
          expect(yield* path(again)).toBe(ordinary);
          failing.does(answers);
          expect(yield* path(again)).toBe(found);
        }

        const unnamed = yield* path(loginPath("linux", { SHELL: "", PATH: ordinary }));
        expect(unnamed?.startsWith(ordinary)).toBe(true);
        expect(yield* path(loginPath("linux", { SHELL: "not\0valid", PATH: ordinary }))).toBe(
          ordinary,
        );
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-hanging-shell-is-ended": property(
    {},
    () =>
      Effect.gen(function* () {
        const shell = yield* shells;
        for (const [name, script, afterHanging, asked] of [
          ["hangs", "exec sleep 60", 60_000, 1],
          ["hangs-again", "exec sleep 60", 0, 2],
          ["stops-halfway", `${partial}\nexec sleep 60`, 60_000, 1],
        ] as const) {
          const hanging = shell(name);
          hanging.does(script);
          const lookup = loginPath(
            "linux",
            { SHELL: hanging.file, PATH: ordinary },
            { answer: 1_000, afterHanging },
          );
          expect(yield* path(lookup)).toBe(ordinary);
          expect(yield* path(lookup)).toBe(ordinary);
          expect(hanging.asked()).toBe(asked);
        }

        const leaving = shell("leaves-a-process");
        const said = leaving.leavesProcess(12);
        expect(yield* path(loginPath("linux", { SHELL: leaving.file, PATH: ordinary }))).toBe(
          ordinary,
        );
        expect(yield* Effect.promise(() => said)).toBe("");
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
