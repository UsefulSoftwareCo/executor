import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  atStart,
  isWork,
  lookAt,
  mayClear,
  standingAfter,
  startedAt,
  workRoot,
  workRoots,
  type Look,
  type Standing,
} from "../src/implementation/remote-starter.ts";
import declarations from "./remote-starter.verifies.ts";

const whole = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const later = 100 * 60 * 60_000;

tests(declarations, {
  "only-two-looks-in-a-row-count": property(
    { looks: Schema.Array(Schema.Literals(["here", "gone", "unknown"])) },
    ({ looks }) =>
      Effect.sync(() => {
        let standing: Standing = atStart;
        let last: Look = "here";
        let gone = false;
        for (const look of looks) {
          standing = standingAfter(standing, { look, wanted: false, now: 0, deadline: later });
          gone ||= last === "gone" && look === "gone";
          expect(standing.kind === "started").toBe(!gone);
          last = look;
        }
      }),
  ),
  "a-wanted-run-goes-on": property(
    { every: whole(1, 120), left: whole(0, 60), keptAt: whole(0, 40) },
    ({ every, left, keptAt }) =>
      Effect.sync(() => {
        const deadline = left * 60_000;
        const until = Math.max(0, Math.min(15 * 60_000, deadline - 5 * 60_000));
        const walk = (kept: number) => {
          let standing = standingAfter(atStart, {
            look: "gone",
            wanted: false,
            now: 0,
            deadline,
          });
          for (let now = 0; now <= later / 60; now += every * 1000) {
            const wanted = now >= kept;
            const before = standing;
            standing = standingAfter(standing, { look: "gone", wanted, now, deadline });
            if (before.kind === "alone" && standing.kind === "lapsed")
              expect(now >= until && !wanted).toBe(true);
            if (standing.kind === "alone") expect(now === 0 || now < until).toBe(true);
          }
          return standing.kind;
        };
        expect(walk(Number.POSITIVE_INFINITY)).toBe("lapsed");
        expect(walk(0)).toBe("kept");
        const kept = keptAt * 60_000;
        if (kept + every * 1000 < until) expect(walk(kept)).toBe("kept");
      }),
  ),
  "a-reused-number-is-not-the-starter": property(
    { start: whole(1, 2 ** 40), other: whole(1, 2 ** 40), name: Schema.String },
    ({ start, other, name }) =>
      Effect.sync(() => {
        const stat = (state: string, at: number) =>
          `7 (${name}) ${state} ${Array.from({ length: 18 }, () => 0).join(" ")} ${at} 5 6\n`;
        const starter = { pid: 7, at: String(start) };
        expect(lookAt(starter, startedAt(stat("S", start)))).toBe("here");
        expect(lookAt(starter, startedAt(stat("Z", start)))).toBe("gone");
        expect(lookAt(starter, startedAt(stat("S", other)))).toBe(
          other === start ? "here" : "gone",
        );
        expect(lookAt(starter, "gone")).toBe("gone");
        expect(lookAt({ pid: 7, at: "gone" }, "gone")).toBe("gone");
        expect(lookAt(starter, startedAt(""))).toBe("unknown");
        expect(lookAt(starter, undefined)).toBe("unknown");
      }),
  ),
  "work-lands-in-the-temporary-folder": property(
    {
      names: Schema.Array(
        Schema.Literals(["srv", "tmp", "T", "var", "a-longer-name", "my jobs", "50%"]),
      ),
    },
    ({ names }) =>
      Effect.sync(() => {
        const temporary = `/${names.join("/")}`;
        const longestSocket = "/xnr-abcdef/cm-bx_12345678.0123456789abcdef";
        const root = workRoot(temporary);
        const fits = temporary.length + longestSocket.length <= 103;
        expect(root).toBe(fits && !/[ %]/u.test(temporary) ? temporary : "/tmp");
        for (const [length, long] of [
          [60, false],
          [61, true],
        ] as const) {
          const path = `/${"a".repeat(length - 1)}`;
          expect(workRoot(path)).toBe(long ? "/tmp" : path);
        }
        expect(workRoots(temporary)).toContain(root);
        expect(workRoots(temporary)).toContain("/tmp");
        expect(isWork("/srv/tmp/xnr-aB3dE6")).toBe(true);
        for (const other of ["xnr-aB3dE6", "/tmp", "/tmp/../xnr-aB3dE6", "/tmp/xnr-aB3dE6/x"])
          expect(isWork(other)).toBe(false);
      }),
  ),
  "only-what-nobody-uses-is-cleared": property(
    {
      minutes: whole(0, 600),
      known: Schema.Boolean,
      looks: Schema.Array(Schema.Literals(["here", "gone", "unknown"])),
    },
    ({ minutes, known, looks }) =>
      Effect.sync(() => {
        const age = minutes * 60_000;
        const used = looks.some((look) => look !== "gone");
        expect(mayClear({ age, known, looks })).toBe(
          !used && looks.length > 0 && minutes >= (known ? 60 : 420),
        );
        expect(mayClear({ age: 60 * 60_000, known: true, looks: ["gone", "here"] })).toBe(false);
        expect(mayClear({ age: 60 * 60_000, known: true, looks: ["gone", "gone"] })).toBe(true);
        expect(mayClear({ age: 59 * 60_000, known: true, looks: ["gone"] })).toBe(false);
      }),
  ),
});
