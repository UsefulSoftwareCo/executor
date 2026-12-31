import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  controls,
  openLoadingPage,
  strokes,
  type Change,
  type Control,
  type WhilePressing,
} from "./early-presses-document.ts";
import declarations from "./early-presses.verifies.ts";

const opens: ReadonlyArray<Control> = ["menu", "dialog", "tab"];
const changes = [
  "nothing",
  "same button again",
  "another name",
  "another place",
  "two alike",
  "a twin beside it",
  "another identity under the same name",
  "the same button moved",
  "the same button renamed",
  "the same button submits",
  "the same button acts",
  "gone",
  "disabled",
  "drawn as another identity by the browser",
  "focus elsewhere",
  "focus elsewhere and away again",
  "another key",
  "a press elsewhere",
  "scrolling",
  "another organization",
  "another's as the focus arrives",
] as const satisfies ReadonlyArray<Change>;
const whilePressing = [
  "ready before the release",
  "another's before the release",
  "another's and another key before the release",
  "another's and scrolling before the release",
  "another's while the key repeats",
  "held down for four seconds",
  "another key before the release",
  "scrolling before the release",
  "the key repeats",
  "pressed twice, another key before the second release",
  "Enter and another key before the release",
  "a tool's click before the release",
  "another key, then ready before the release",
  "held down for four seconds, not ready",
] as const satisfies ReadonlyArray<WhilePressing>;
const stillThere: ReadonlyArray<Change | WhilePressing> = [
  "nothing",
  "same button again",
  "ready before the release",
];
const withKeysOnly: ReadonlyArray<WhilePressing> = [
  "another's while the key repeats",
  "the key repeats",
  "pressed twice, another key before the second release",
  "Enter and another key before the release",
  "a tool's click before the release",
];
const isWhilePressing = (change: Change | WhilePressing): change is WhilePressing =>
  whilePressing.some((one) => one === change);

tests(declarations, {
  "only-an-opener-still-in-its-place-opens-late": property(
    {
      control: Schema.Literals(Object.keys(controls) as Array<Control>),
      change: Schema.Literals([...changes, ...whilePressing]),
      keyboard: Schema.Boolean,
      changesAfter: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
      readyAfter: Schema.Literals([0, 500, 1800, 3100, 6000]),
    },
    ({ control, change, keyboard, changesAfter, readyAfter }) =>
      Effect.gen(function* () {
        const during = isWhilePressing(change) ? change : undefined;
        if (during !== undefined && !opens.includes(control)) return;
        if (during !== undefined && withKeysOnly.includes(during) && !keyboard) return;
        const load = (script?: string) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const opened = openLoadingPage(control, script);
              const whileDown = during === undefined ? undefined : opened.pressing[during];
              if (keyboard) opened.pressWithKeyboard(whileDown);
              else opened.pressWithMouse(whileDown);
              opened.wait(changesAfter);
              if (!isWhilePressing(change)) opened.after[change]();
              opened.wait(readyAfter);
              opened.becomeReady();
              opened.wait(4000);
              return opened;
            }),
            (opened) => Effect.sync(opened.close),
          );
        const page = yield* load();
        const late = page.reported().filter(({ outcome }) => outcome === "opened");
        if (during !== undefined && during !== "ready before the release") {
          expect(page.fired).toEqual((yield* load("")).fired);
          expect(late).toEqual([]);
        } else {
          const inTime = readyAfter < 3000 || during !== undefined;
          const movesTheFocus = keyboard || control === "tab";
          const unaffected =
            stillThere.includes(change) ||
            (change === "another's as the focus arrives" && !movesTheFocus);
          expect(page.fired).toEqual(
            opens.includes(control) && unaffected && inTime ? ["Ada"] : [],
          );
          const byTheBrowser = control === "dialog" && during !== undefined;
          expect(late).toHaveLength(byTheBrowser ? 0 : page.fired.length);
        }
        const before = page.fired.length;
        if (change === "gone" || change === "disabled") return;
        page.pressWithMouse();
        expect(page.fired.length).toBe(before + 1);
      }),
    { runs: 400 },
  ),
  "overlapping-keys-open-only-a-whole-press": property(
    {
      control: Schema.Literals(["menu", "dialog", "tab"]),
      typed: Schema.Array(Schema.Literals(strokes)).check(Schema.isMaxLength(10)),
    },
    ({ control, typed }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const page = yield* Effect.acquireRelease(
            Effect.sync(() => openLoadingPage(control)),
            (opened) => Effect.sync(opened.close),
          );
          const { endsWithAWholePress } = page.type(typed);
          page.wait(100);
          page.becomeReady();
          page.wait(1000);
          expect(page.fired).toEqual(endsWithAWholePress ? ["Ada"] : []);
        }),
      ),
    { runs: 400 },
  ),
});
